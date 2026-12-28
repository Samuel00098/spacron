//! Bots: agents that live outside every project and work for you on a
//! schedule or on demand.
//!
//! The same runner serves two hosts:
//! - **a box** (`spacron-server`), so bots keep working while the laptop is
//!   closed — reached through the server's invoke dispatch (`box_bot*`);
//! - **this PC**, for people without a box yet — the desktop app runs the same
//!   loop in-process over its own folder (`commands/local_bots.rs`).
//!
//! A bot is an automation that is not tied to a project folder. Each bot gets
//! its own home folder, which persists between runs, so a bot can keep notes,
//! drafts and results from one run to the next. Agents are the installed CLIs
//! in their CLI's headless mode.
//!
//! Scheduling works exactly like automations (see `automations.rs`): the
//! desktop owns the schedule language and the time zone, so it sends each
//! bot's upcoming run times as epoch milliseconds and the runner only notices
//! that a time has passed.
//!
//! Files, all under `<root>/.spacron/bots/`:
//! - `bots.json`  — what the desktop last synced
//! - `mcp.json`   — the MCP servers bots may use (`--mcp-config`)
//! - `runs.json`  — run records, newest first
//! - `fired.json` — the last occurrence handled per bot
//! - `logs/<run id>.log`
//! - `home/<bot id>/` — the bot's own working folder

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Notify;

use super::automations::{agent_command, due, now_ms, read_json, spawn_headless, write_json, STOPPED_BY_USER};

const TICK: Duration = Duration::from_secs(30);
const MAX_RUNS: usize = 300;
/// The most of a log `log` sends back; the start is trimmed.
const MAX_LOG_BYTES: usize = 64 * 1024;
const MAX_INSTRUCTIONS: usize = 20_000;
const MAX_SOUL: usize = 8_000;
const MAX_MCP_CONFIG: usize = 256 * 1024;
const MAX_MESSAGE: usize = 50_000;
/// One attached file, after decoding.
const MAX_ATTACHMENT_BYTES: usize = 8 * 1024 * 1024;
const MAX_ATTACHMENTS: usize = 10;
/// Images sent back for chat thumbnails.
const MAX_PREVIEW_BYTES: u64 = 3 * 1024 * 1024;
/// The box's own MCP server key (`box_mcp.rs`) and its tools.
pub(crate) const BOX_TOOLS_KEY: &str = "spacron-box";
/// Spacron's own MCP server on the desktop (`spacron-mcp`) and its desktop
/// tools (computer use on this PC, Windows; see docs/computer-use.md).
pub(crate) const SPACRON_TOOLS_KEY: &str = "spacron-mcp";
const PC_DESKTOP_TOOLS: [&str; 12] = [
    "desktop_list_windows", "desktop_ui_tree", "desktop_screenshot", "desktop_find", "desktop_annotate",
    "desktop_click", "desktop_type", "desktop_key", "desktop_scroll", "desktop_drag",
    "desktop_focus_window", "desktop_actions",
];
const BOX_DESKTOP_TOOLS: [&str; 7] = [
    "desktop_screenshot", "desktop_list_windows", "desktop_click", "desktop_type", "desktop_key", "desktop_scroll", "desktop_launch",
];
const BOX_TOOLS: &[&str] = &[
    "list_agents", "read_agent_output", "send_to_agent", "report_status", "plugin_creator_guide",
    "spawn_agent", "delegate_task", "check_task", "bounce_task",
    "desktop_screenshot", "desktop_list_windows", "desktop_click", "desktop_type", "desktop_key", "desktop_scroll", "desktop_launch",
];
/// Box tools that start programs or agents, which could hold more access
/// than the bot itself: Full access only.
const FULL_ONLY_TOOLS: &[&str] = &["desktop_launch", "spawn_agent", "delegate_task", "check_task", "bounce_task"];
/// How much of the conversation each run sees: the last few exchanges, each
/// reply trimmed to its end.
const CONTEXT_RUNS: usize = 6;
const CONTEXT_REPLY_CHARS: usize = 1_500;
/// Bot Builder limits per run.
const MAX_PROPOSALS: usize = 10;
const MAX_PROPOSAL_BYTES: u64 = 32 * 1024;

/// What a bot may do on its own. Nobody is there to approve anything, so the
/// level is decided up front and turned into each CLI's own flags.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Access {
    /// Read, search the web and use connectors; never write files.
    #[default]
    Research,
    /// Also create and edit files, inside its own home folder.
    Folder,
    /// Everything, commands included. The CLI's "skip all permissions" mode.
    Full,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BoxBot {
    pub id: String,
    pub name: String,
    pub instructions: String,
    /// Optional `SOUL.md` content: identity, voice, principles and boundaries.
    #[serde(default)]
    pub soul: Option<String>,
    /// The agent's launch command as the desktop knows it, e.g. `claude`.
    pub agent: String,
    #[serde(default)]
    pub model: Option<String>,
    /// Whether the schedule fires. Run now works either way.
    pub enabled: bool,
    /// Upcoming run times, epoch ms, ascending. Empty for a manual-only bot.
    #[serde(default)]
    pub occurrences: Vec<u64>,
    #[serde(default)]
    pub access: Access,
    /// Give the agent the synced MCP servers (`mcp.json`).
    #[serde(default)]
    pub connectors: bool,
    /// Which of the synced MCP servers this bot gets (config keys). `None`
    /// means all of them when `connectors` is on (bots saved before the picker).
    #[serde(default)]
    pub mcp_keys: Option<Vec<String>>,
    /// May create other bots (see [`collect_proposals`]).
    #[serde(default)]
    pub can_create_bots: bool,
    /// May use the desktop tools (`desktop_*`): the box's virtual desktop,
    /// or this PC's screen through Spacron's own tools.
    #[serde(default)]
    pub computer_use: bool,
    #[serde(default)]
    pub voice_over: bool,
    #[serde(default)]
    pub image_provider: Option<String>,
    #[serde(default)]
    pub video_provider: Option<String>,
    #[serde(default)]
    pub voice_over_provider: Option<String>,
    #[serde(default)]
    pub speech_settings: Option<BotSpeechSettings>,
    #[serde(default)]
    pub voice_only: bool,
    /// May open and drive web pages (Playwright on a box, in-app Chromium on this PC).
    #[serde(default)]
    pub browser: bool,
    /// On this PC: open a visible tab in Spacron's Browser panel instead of running hidden.
    #[serde(default)]
    pub browser_visible: bool,
    /// May answer with interactive visuals (`::spacron-visual{…}`): HTML pages
    /// written to `visuals/` in its home. Needs file access, so a bot that
    /// cannot write files never gets the instructions.
    #[serde(default)]
    pub chat_visuals: bool,
    /// Extra context the desktop adds to the prompt (the Bot Builder gets the
    /// connectors, agents and avatars it may choose from).
    #[serde(default)]
    pub extra_context: Option<String>,
    /// One project folder (a path on the machine the bot runs on) the bot may
    /// also work in, beside its own home. With "Work in its folder" it can write
    /// there too, so a result can land in a project without full access.
    #[serde(default)]
    pub project_dir: Option<String>,
}

impl BoxBot {
    /// The project folder, when one is set and still exists here.
    fn project(&self) -> Option<&str> {
        self.project_dir.as_deref().map(str::trim).filter(|p| !p.is_empty() && Path::new(p).is_dir())
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotsConfig {
    #[serde(default)]
    pub bots: Vec<BoxBot>,
    /// Master switch: when off, no schedule fires.
    #[serde(default = "yes")]
    pub enabled: bool,
    /// How late a run may still start; 0 means only on time (one tick of slack).
    #[serde(default = "fifteen")]
    pub catch_up_minutes: u64,
    /// A run still going after this long is stopped.
    #[serde(default = "sixty")]
    pub max_run_minutes: u64,
    /// `{ "mcpServers": { … } }`, written to `mcp.json`. Not kept in `bots.json`.
    #[serde(default, skip_serializing)]
    pub mcp_config: Option<String>,
}

fn yes() -> bool { true }
fn fifteen() -> u64 { 15 }
fn sixty() -> u64 { 60 }

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotRun {
    pub id: String,
    pub bot_id: String,
    pub name: String,
    pub started_at: u64,
    #[serde(default)]
    pub finished_at: Option<u64>,
    /// running | completed | failed | stopped | missed | interrupted
    pub status: String,
    /// manual | schedule | chat
    #[serde(default)]
    pub trigger: String,
    #[serde(default)]
    pub detail: Option<String>,
    /// Root-relative log path.
    #[serde(default)]
    pub log: Option<String>,
    /// The chat message that started this run, if the user sent one.
    #[serde(default)]
    pub message: Option<String>,
    /// Files the user attached to that message, relative to the bot's home.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<String>,
}

fn dir(root: &Path) -> PathBuf {
    root.join(".spacron").join("bots")
}

/// A bot's own working folder. Ids are checked by [`valid_id`] before they
/// reach a path, so this never escapes `home/`.
fn home(root: &Path, bot_id: &str) -> PathBuf {
    dir(root).join("home").join(bot_id)
}

/// Keep `<bot home>/SOUL.md` aligned with the bot's synced soul. Writing it
/// from the desktop-owned definition keeps local and remote hosts in sync and
/// prevents unattended runs from permanently rewriting their own identity.
fn sync_soul_file(root: &Path, bot: &BoxBot) {
    let dir = home(root, &bot.id);
    let path = dir.join("SOUL.md");
    match bot.soul.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(soul) => {
            if std::fs::create_dir_all(&dir).is_ok() {
                let _ = std::fs::write(&path, format!("{soul}\n"));
            }
        }
        None => {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// Ids become folder names, so only plain characters are allowed.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// One writer at a time for the JSON files: the tick loop and `run now` both touch them.
fn file_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Stop signals for runs in progress, by run id.
fn running() -> &'static Mutex<HashMap<String, Arc<Notify>>> {
    static RUNNING: OnceLock<Mutex<HashMap<String, Arc<Notify>>>> = OnceLock::new();
    RUNNING.get_or_init(Default::default)
}

fn update_runs(root: &Path, f: impl FnOnce(&mut Vec<BotRun>)) {
    let _guard = file_lock().lock();
    let path = dir(root).join("runs.json");
    let mut runs: Vec<BotRun> = read_json(&path);
    f(&mut runs);
    runs.truncate(MAX_RUNS);
    let _ = write_json(&path, &runs);
}

fn finish(root: &Path, run_id: &str, status: &str, detail: Option<String>) {
    update_runs(root, |runs| {
        if let Some(r) = runs.iter_mut().find(|r| r.id == run_id && r.status == "running") {
            r.status = status.into();
            r.finished_at = Some(now_ms());
            r.detail = detail;
        }
    });
}

/// What the agent is told on every run: who it is, that its folder persists,
/// what it may do, and that nobody is there to answer questions.
pub(crate) fn bot_prompt(bot: &BoxBot) -> String {
    let access = match bot.access {
        Access::Research => "You may read, search the web and use your tools, but you cannot create or change files, \
so put the full result in your final answer.",
        Access::Folder => "You may create and edit files in your home folder; save results there as files.",
        Access::Full => "You have full access, including running commands. Stay inside your home folder unless the job says otherwise.",
    };
    format!(
        "You are \"{name}\", a Spacron bot running unattended. \
Your current folder is your own home folder and it persists between runs: anything kept there (for example a \
NOTES.md file) is still there next time. {access} Nobody is watching this run, so do not wait for input or ask \
questions; do the work and finish with a short summary of what you did.{writing}{files}{browser}{visuals}{media}{soul}\n\nYour job:\n{instructions}",
        name = bot.name.trim(),
        instructions = bot.instructions.trim(),
        writing = WRITING_PROMPT,
        files = if bot.access != Access::Research { FILES_PROMPT } else { "" },
        browser = browser_prompt(bot),
        visuals = visuals_prompt(bot),
        media = media_prompt(bot),
        soul = soul_prompt(bot),
    ) + &project_prompt(bot)
}

fn soul_prompt(bot: &BoxBot) -> String {
    let Some(soul) = bot.soul.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return String::new();
    };
    format!(
        "\n\nYour soul (SOUL.md, defining your identity, voice, principles and boundaries; follow it in every reply and do not overwrite SOUL.md yourself):\n{soul}"
    )
}

fn media_prompt(bot: &BoxBot) -> String {
    let mut prompt = String::from("\n\nWhen the user asks to generate an image or video with Higgsfield, call the connected Higgsfield MCP tool directly. The Higgsfield connector takes precedence over built-in generation and the Spacron fallback for that request. If its tools are unavailable or generation fails, explain why before using any other provider, and only switch if the user agrees. For requests without a named provider, use built-in generation when the session exposes it, then use the configured Spacron fallback. Never look for or ask for raw API keys. Link the finished file or the connector's result in your reply.");
    for (kind, provider) in [("image", &bot.image_provider), ("video", &bot.video_provider)] {
        match provider {
            Some(provider) => prompt.push_str(&format!("\nYour {kind} fallback is {provider}. Use the Spacron generate_{kind} tool if needed.")),
            None => prompt.push_str(&format!("\nFor a request without a named provider, if built-in {kind} generation is unavailable, tell the user to open Edit bot > Tools and connectors and choose a {kind} fallback provider. A fallback needs a local bot with write access and a saved provider key.")),
        }
    }
    prompt
}

fn browser_prompt(bot: &BoxBot) -> String {
    if !bot.browser {
        return String::new();
    }
    let introduction = if bot.browser_visible {
        "\n\nYou have a live web browser through the browser_* tools (browser_navigate, browser_snapshot, browser_click, browser_type, browser_take_screenshot, browser_tabs). The user turned on \"Show the browser while it works\" so they can watch you browse in Spacron's side browser. Whenever the user or your job asks you to use the browser, open a website, or search in the browser, use browser_navigate and the other browser_* tools instead of a text-only web search tool."
    } else {
        "\n\nYou have a web browser through the browser_* tools (browser_navigate, browser_snapshot, browser_click, browser_type, browser_take_screenshot, browser_tabs). Whenever the user or your job asks you to use the browser, open a website, or interact with web pages, use browser_navigate and the other browser_* tools."
    };
    format!(
        "{introduction}\n\nUse browser_navigate to open a site. To search a site that is open, such as YouTube or Google, use the search box on its page: browser_type with submit, not a results URL.\n\nAfter navigation or a page-changing action, use browser_snapshot to check the current page and verify the result. Use element refs from the latest snapshot. If a ref is stale or an element cannot be found, snapshot again and use the current ref for the intended control. Use browser_tabs with action=list when a link opens another tab or the active tab is unclear.\n\nIf you land on a wrong page or an error page, check the URL and the error before choosing a recovery. Use browser_navigate_back if the previous page was useful. If the error is in a disposable tab you opened for this job, list tabs and close that specific tab with browser_tabs action=close and its index, then select the working tab or navigate to the corrected URL. Close only tabs you opened for this job. Get a fresh snapshot after recovery. Retry only after correcting the URL, tab, or element ref, or after a transient condition has cleared. For an action with side effects, check whether it already succeeded before attempting it again. Respect access denials and report the blocker if recovery fails."
    )
}

const FILES_PROMPT: &str = "\n\nWhenever you create or update a file for the user, always list the file(s) in your final answer as clickable Markdown links using the full path (for example [report.md](full/path/to/report.md)), so the user can click to open them directly in Spacron's editor.";

/// What the bot is told about its project folder, if it has one.
fn project_prompt(bot: &BoxBot) -> String {
    let Some(dir) = bot.project() else { return String::new() };
    match bot.access {
        Access::Research => format!("

The user's project folder is {dir}. You may read it, but not change it."),
        _ => format!("

You may also work in the user's project folder: {dir}. When the user wants a result in their project, save it there (use full paths inside that folder). It is their project, so change only what the job or the user asks for, and never delete, move or reorganise anything else in it. Everything else still goes in your own home folder."),
    }
}

/// How a bot's answers read. Dashes used as punctuation make replies feel
/// machine-written, so they are kept out unless a word itself needs one.
const WRITING_PROMPT: &str = "\n\nWrite your answer in plain, natural sentences. Do not use dashes as punctuation: \
no em dashes or en dashes, and no hyphen standing between two parts of a sentence. Use a comma, a colon, brackets or a \
new sentence instead. Keep a hyphen only where the word, name, number range or code itself is written with one.";

/// Whether this bot's run is told it can answer with interactive visuals. A
/// Research bot cannot write the page itself, so it puts the HTML in its answer
/// and the runner saves it (`inline_visuals`); no file access is granted.
fn wants_visuals(bot: &BoxBot) -> bool {
    bot.chat_visuals
}

/// The visuals instructions for this bot: write a file, or (Research) answer
/// with a fenced HTML block that the runner turns into a page.
fn visuals_prompt(bot: &BoxBot) -> String {
    if !wants_visuals(bot) {
        return String::new();
    }
    if bot.access != Access::Research {
        return VISUALS_PROMPT.to_string();
    }
    let style = VISUALS_PROMPT.find(VISUALS_STYLE_MARKER).map(|i| &VISUALS_PROMPT[i..]).unwrap_or("");
    format!("{RESEARCH_VISUALS_INTRO}{style}")
}

const VISUALS_STYLE_MARKER: &str = "Put your data, styles and scripts inline;";

const RESEARCH_VISUALS_INTRO: &str = "\n\nYour answer is shown in a chat that can display interactive visuals (charts, tables, \
dashboards, small tools) inline. Most answers should be plain text: do not make one for a greeting, a short answer, a yes or no, or a simple list. Only when a visual would explain the result clearly better than text, put ONE \
complete, self-contained HTML page (under 512 KB) in your final answer, in a fenced block whose first line is \
```spacron-html title=\"Latency by region\" and whose last line is ```. Do not try to save it as a file: you cannot. It is shown \
above the rest of your answer by itself (at most 8 per answer). ";

/// Turn each ```spacron-html block in a reply into a saved page and a
/// `::spacron-visual` line, so a bot that cannot write files still shows visuals.
/// The runner writes the page (never the bot), under the bot's own `visuals/`
/// folder, named by its content so reading the same log again changes nothing.
fn inline_visuals(root: &Path, bot_id: &str, text: &str) -> String {
    use std::hash::{Hash, Hasher};
    if !text.contains("```spacron-html") {
        return text.to_string();
    }
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let (mut i, mut made) = (0, 0);
    while i < lines.len() {
        let line = lines[i].trim_end_matches('\r');
        let info = line.trim_start_matches(' ').strip_prefix("```spacron-html");
        let indent = line.len() - line.trim_start_matches(' ').len();
        let close = info.filter(|_| indent <= 3 && made < 8)
            .and_then(|_| (i + 1..lines.len()).find(|&j| lines[j].trim_end_matches('\r').trim() == "```"));
        let (Some(info), Some(close)) = (info, close) else {
            out.push(lines[i].to_string());
            i += 1;
            continue;
        };
        let html = lines[i + 1..close].join("\n");
        let title: String = info.split_once("title=\"")
            .and_then(|(_, rest)| rest.split_once('"'))
            .map(|(t, _)| t.chars().filter(|c| !c.is_control() && *c != '\\').take(120).collect())
            .unwrap_or_default();
        if html.trim().is_empty() || html.len() as u64 > MAX_VISUAL_BYTES {
            out.push(lines[i].to_string());
            i += 1;
            continue;
        }
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        html.hash(&mut hasher);
        let name = format!("inline-{:016x}.html", hasher.finish());
        let folder = home(root, bot_id).join("visuals");
        let path = folder.join(&name);
        if !path.is_file() && (std::fs::create_dir_all(&folder).is_err() || std::fs::write(&path, &html).is_err()) {
            out.push(lines[i].to_string());
            i += 1;
            continue;
        }
        out.push(if title.is_empty() {
            format!("::spacron-visual{{file=\"{name}\"}}")
        } else {
            format!("::spacron-visual{{file=\"{name}\" title=\"{title}\"}}")
        });
        made += 1;
        i = close + 1;
    }
    out.join("\n")
}

const VISUALS_PROMPT: &str = "\n\nYour answer is shown in a chat that can display interactive visuals (charts, tables, \
dashboards, small tools) inline. Most answers should be plain text: do not make one for a greeting, a short answer, a yes or no, or a simple list. Only when a visual would explain the result clearly better than text, write ONE complete, self-contained \
HTML file in the visuals folder of your home folder, under 512 KB, with a new file name each time (letters, digits, \
. _ - only, ending in .html, for example latency-by-region-7c1e.html). It then appears above your answer by itself. If you \
have the html_preview tool, check the page with it before saving. Only to place it somewhere else in your answer, add on its own line, \
outside any code block: ::spacron-visual{file=\"latency-by-region-7c1e.html\" title=\"Latency by region\"} (file is the bare \
name, never a path; at most 8 per answer). Put your data, styles and scripts inline; the page cannot make network requests. Design for a 300px-wide phone and large screens. Use the theme, clear type and no nested card shell. Stack diagrams on narrow screens, wrap whole chips, leave the top right clear for expand, and use 44px tap targets. Use native checkboxes, ranges or selects in stable order and update summaries on input and change. For built-in styles use data-spacron on containers: grid with step children for diagrams, chips for tokens, or checklist with progress and labeled checkboxes. Keep dependencies inline for mobile. Make it \
interactive where it helps (controls, sliders, toggles) and style it with the CSS variables --background, --foreground, \
--card, --muted, --muted-foreground, --accent, --accent-foreground, --border, --radius, --font-sans and --chart-1 through --chart-5, each with a fallback value. \
Use these variables for every surface, label and control, and leave the host's root variables intact. Pair accent fills with \
--accent-foreground, and use --foreground for headings rather than fixed white or black. Check readability in both themes. For canvas and JS charts, \
read the computed CSS variables at startup and redraw on the window's spacron:theme event while preserving user input. To let the user send something back to you, add a button that calls window.spacron.compose(\"a plain-language request\"): it puts that \
text in their message box for them to review and send. Whenever your work creates or updates files, you can also list them with clickable buttons that call window.spacron.openFile(\"full/path/to/file\") (optional second argument: line number) to open them directly in Spacron's editor. When the visual is about a bot, take the user there with \
window.spacron.openBot(\"bot name or id\") (or openBots() for the list, newBot() to start one). Show a bot only with its real app picture, never an emoji or other icon: <img data-spacron-bot-icon=\"bot name or id\"> is filled in automatically with the picture the bot actually has (window.spacron.bots lists {id, name, icon}). The pictures are the 24 built-in avatars in window.spacron.avatars ({id, label, icon}), shown with <img data-spacron-avatar=\"avatar id\">; use only those. The window events spacron:bots and spacron:avatars fire when the lists arrive. A button that sends a message to a bot, such as the one just created, calls window.spacron.sendToBot(\"bot name or id\", \"message\"): it opens that bot and puts the message in its box. Never give an element an id or name that is also a browser global (open, close, name, location, top, parent, status, event): \
open.onclick = ... then changes the window, not your button, and the control silently does nothing. Use ids like openBtn and \
attach handlers with document.getElementById(...). Always also write the key result in plain text.";

/// Extract assistant text from OpenCode's newline-delimited run events.
fn opencode_events(log: &str) -> Option<(String, usize)> {
    let mut structured = false;
    let mut parts = Vec::new();
    let mut tools = 0;
    for line in log.lines().filter(|line| line.trim_start().starts_with('{')) {
        let Ok(event) = serde_json::from_str::<Value>(line) else { continue };
        if !event["sessionID"].is_string() || !event["timestamp"].is_number() {
            continue;
        }
        match event["type"].as_str() {
            Some("text") if event["part"]["type"] == "text" => {
                structured = true;
                if let Some(text) = event["part"]["text"].as_str() {
                    parts.push(text.to_owned());
                }
            }
            Some("tool_use") => {
                structured = true;
                tools += 1;
            }
            Some("step_start" | "step_finish" | "reasoning" | "error") => structured = true,
            _ => {}
        }
    }
    structured.then(|| (parts.join("\n\n"), tools))
}

/// The usage-account provider for an agent program, as the desktop names it
/// (`accountProviderFor`): `agy` is Antigravity, `cursor-agent` is Cursor.
fn account_provider(program: &str) -> String {
    let base = program.rsplit(['/', '\\']).next().unwrap_or(program);
    let name = Path::new(base).file_stem().and_then(|s| s.to_str()).unwrap_or(base).to_ascii_lowercase();
    match name.as_str() {
        "agy" => "antigravity".into(),
        "cursor-agent" => "cursor".into(),
        _ => name,
    }
}

/// Codex's `exec --json` events: the agent's messages, and the error a failed
/// turn ended with. `None` when the log is not Codex JSON (an older run, or
/// another agent). Without `--json` Codex prints its banner, the whole prompt and
/// any hook lines into the log, and all of that used to show as the bot's reply.
fn codex_events(log: &str) -> Option<(String, Option<String>, usize)> {
    let mut structured = false;
    let mut reply = String::new();
    let mut error = None;
    let mut tools = 0;
    for line in log.lines().filter(|line| line.trim_start().starts_with('{')) {
        let Ok(event) = serde_json::from_str::<Value>(line) else { continue };
        let Some(kind) = event["type"].as_str() else { continue };
        match kind {
            "item.completed" => {
                structured = true;
                let item = &event["item"];
                if matches!(item["type"].as_str(), Some("command_execution" | "file_change" | "mcp_tool_call" | "web_search" | "collab_tool_call")) {
                    tools += 1;
                }
                if item["type"] == "agent_message" && item["phase"] != "commentary" {
                    if let Some(text) = item["text"].as_str().filter(|text| !text.trim().is_empty()) {
                        // Exec JSON can omit phases. The last agent message is the reply.
                        reply = text.to_owned();
                    }
                }
            }
            "turn.failed" => {
                structured = true;
                if let Some(message) = event["error"]["message"].as_str() {
                    error = Some(message.to_owned());
                }
            }
            "error" => {
                structured = true;
                if let Some(message) = event["message"].as_str() {
                    error.get_or_insert_with(|| message.to_owned());
                }
            }
            "thread.started" | "turn.started" | "turn.completed" | "item.started" | "item.updated" => structured = true,
            _ => {}
        }
    }
    structured.then_some((reply, error, tools))
}

fn agent_output(log: &str) -> Option<(String, usize)> {
    opencode_events(log).or_else(|| codex_events(log).map(|(reply, _, tools)| (reply, tools)))
}

/// The agent's own answer from a run log, when the agent writes structured
/// output Spacron can read; `None` means show the log as it is.
fn agent_reply(log: &str) -> Option<String> {
    agent_output(log).map(|(reply, _)| reply)
}

/// Why a run failed, in the agent's words, when its log says so.
fn agent_error(log: &str) -> Option<String> {
    codex_events(log).and_then(|(_, error, _)| error)
}

/// The end of a run's output, for the conversation the next run sees.
fn reply_tail(root: &Path, run: &BotRun) -> String {
    let text = run.log.as_deref().and_then(|l| std::fs::read(root.join(l)).ok())
        .map(|b| String::from_utf8_lossy(&b).trim().to_string()).unwrap_or_default();
    let text = agent_reply(&text).unwrap_or(text);
    if text.chars().count() <= CONTEXT_REPLY_CHARS {
        return text;
    }
    let skip = text.chars().count() - CONTEXT_REPLY_CHARS;
    format!("…{}", text.chars().skip(skip).collect::<String>())
}

/// The recent conversation with this bot, oldest first: each finished run's
/// message (if the user sent one) and the end of what the bot answered.
/// Runs started before `since` belong to an earlier chat and are left out
/// (a "New chat" starts fresh; 0 keeps everything).
fn conversation(root: &Path, bot_id: &str, skip_run: &str, since: u64) -> String {
    let runs: Vec<BotRun> = read_json(&dir(root).join("runs.json"));
    let mut recent: Vec<&BotRun> = runs.iter()
        .filter(|r| r.bot_id == bot_id && r.id != skip_run && r.status == "completed" && r.started_at >= since)
        .take(CONTEXT_RUNS)
        .collect();
    recent.reverse();
    let mut out = String::new();
    for run in recent {
        match run.message.as_deref() {
            Some(m) => out.push_str(&format!("User: {}\n", m.trim())),
            None => out.push_str(&format!("({} run)\n", if run.trigger == "schedule" { "Scheduled" } else { "Manual" })),
        }
        let reply = reply_tail(root, run);
        if !reply.is_empty() {
            out.push_str(&format!("You: {reply}\n"));
        }
        out.push('\n');
    }
    out
}

/// Everything one run is told: who it is and its job, what it may do, what
/// has been said so far, and the user's new message if there is one.
#[cfg(test)]
pub(crate) fn run_prompt(bot: &BoxBot, history: &str, message: Option<&str>) -> String {
    run_prompt_with(bot, history, message, &[])
}

/// [`run_prompt`] plus the files the user attached to the message.
pub(crate) fn run_prompt_with(bot: &BoxBot, history: &str, message: Option<&str>, attachments: &[String]) -> String {
    let mut prompt = bot_prompt(bot);
    if bot.can_create_bots {
        prompt.push_str(BUILDER_PROMPT);
    }
    if let Some(extra) = bot.extra_context.as_deref().filter(|e| !e.trim().is_empty()) {
        prompt.push_str("\n\n");
        prompt.push_str(extra.trim());
    }
    if !history.trim().is_empty() {
        prompt.push_str("\n\nRecent conversation with the user, oldest first:\n");
        prompt.push_str(history.trim_end());
    }
    if let Some(m) = message.filter(|m| !m.trim().is_empty()) {
        prompt.push_str("\n\nThe user just sent you this message. Answer them directly, using your job and the conversation as context:\n");
        prompt.push_str(m.trim());
        if bot.voice_over && bot.access != Access::Research {
            prompt.push_str("\n\nFor voice-over requests in this chat, you may ask the user to choose a voice despite the unattended-run guidance above. Use list_voice_over_voices to offer a short list from the configured provider, include gender when provided, and offer playable samples or a recommendation tailored to the script. If the user asks for samples, use generate_voice_over with preview set to true and link each sample. If the user has already chosen a voice or asks you to pick, render the full script using that choice.");
        }
    }
    if !attachments.is_empty() {
        prompt.push_str("\n\nThe user attached these files, saved in your folder (paths relative to it). Open them with your tools; images can be read directly:\n");
        for a in attachments {
            prompt.push_str(&format!("- {a}\n"));
        }
    }
    prompt
}

const BUILDER_PROMPT: &str = "\n\nYou can create new bots for the user. To create one, write a JSON file in the \
new-bots folder of your home folder (for example new-bots/morning-digest.json), one file per bot, with these fields: \
\"name\" (short), \"instructions\" (that bot's standing job, written as instructions to it), \
\"soul\" (optional Markdown for the bot's SOUL.md: its identity, voice, principles and boundaries), \
\"soulFile\" (optional bare .md filename in new-bots, for example \"morning-digest.soul.md\", if you write the bot's SOUL.md as a separate Markdown file; a matching <name>.soul.md file next to <name>.json is also picked up automatically), \
\"starterPrompts\" (three distinct example messages the user could send to this bot for its specific job, each at most 160 characters), \"schedule\" \
(\"manual\", \"hourly\", \"daily\", \"weekdays\" or \"weekly\"), \"time\" (\"HH:MM\"), \"day\" (0 = Sunday, for weekly), \
\"access\" (\"research\", \"folder\" or \"full\"; never more than your own access), \"browser\" (true if it needs to open \
and use web pages), \"connectors\" (a list of connector names it needs, from the ones listed below), \"avatar\" \
(one of the avatar names listed below) and \"agent\" (optional, one of the agents listed below). Spacron adds each \
bot for the user right after this run and saves its SOUL.md into the new bot's home folder, with its schedule off until the user turns it on. Ask the user a question \
instead if you do not know enough to write a good bot, and tell them which bots you created.";

/// The MCP server keys in an `mcp.json` body.
#[cfg(test)]
fn mcp_keys(config: &str) -> Vec<String> {
    serde_json::from_str::<Value>(config)
        .ok()
        .and_then(|v| v.get("mcpServers").and_then(|s| s.as_object()).map(|m| m.keys().cloned().collect()))
        .unwrap_or_default()
}

/// Bot-only launch modes. Box Automations keep their existing supported agents.
fn bot_agent_command(agent: &str, prompt: &str, model: Option<&str>) -> Result<Vec<String>, String> {
    let mut parts = agent.split_whitespace();
    let exe = parts.next().ok_or("No agent chosen.")?;
    let name = exe.rsplit(['/', '\\']).next().unwrap_or(exe);
    let name = Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or(name).to_ascii_lowercase();
    let (mode, model_flag, prompt_flag) = match name.as_str() {
        "agy" => (None, Some("--model"), Some("--print")),
        "pi" | "cursor-agent" => (Some("--print"), Some("--model"), None),
        "grok" => (None, Some("--model"), Some("--single")),
        "dsh" => (Some("headless"), None, None),
        "kilo" => (Some("run"), Some("--model"), None),
        _ => return agent_command(agent, prompt, model),
    };
    let mut argv = vec![exe.to_owned()];
    argv.extend(parts.map(str::to_owned));
    argv.extend(mode.map(str::to_owned));
    if let (Some(flag), Some(model)) = (model_flag, model.filter(|m| !m.is_empty() && *m != "default")) {
        argv.extend([flag.to_owned(), model.to_owned()]);
    }
    argv.extend(prompt_flag.map(str::to_owned));
    argv.push(prompt.to_owned());
    Ok(argv)
}

/// The run's connectors as Codex `-c mcp_servers.<key>.…` overrides. Codex has
/// no `--mcp-config`; it reads servers from `~/.codex/config.toml`, but accepts
/// the same keys per launch. Args are passed as argv, so no shell quoting.
///
/// Codex speaks only streamable HTTP, so Spacron's own SSE address is swapped
/// for its `/mcp` twin (same port and token), and a server that needs custom
/// headers is skipped: Codex cannot carry them (the desktop's agent launcher
/// skips the same ones).
///
/// A bot's `codex exec` runs with approval policy `never` unless it has full
/// access (see `bot_command`), which would reject every MCP call with "MCP tool call requires
/// approval, but approval policy is never". Each server this bot was explicitly
/// given therefore gets `default_tools_approval_mode = "approve"`, while any
/// tools disabled by the bot's switches (`desktop_*`, `browser_*`, box launch
/// tools) are listed in `disabled_tools`.
///
/// Codex does not wait for a server that is still starting: its first turn
/// goes ahead without those tools, and a bot's run is a single turn. Spacron's
/// own server is therefore `required`, which makes Codex wait for it. That also
/// fails the whole run when the server is down, so it is only asked for while
/// the server answers.
fn codex_mcp_flags(bot: &BoxBot, path: &Path) -> Vec<String> {
    let Some(servers) = std::fs::read_to_string(path).ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get("mcpServers").and_then(|s| s.as_object()).cloned()) else { return Vec::new() };
    let toml = |v: &str| serde_json::to_string(v).unwrap_or_default();
    let mut flags: Vec<String> = Vec::new();
    let mut add = |key: &str, field: &str, value: String| {
        flags.extend(["-c".to_string(), format!("mcp_servers.{key}.{field}={value}")]);
    };
    for (key, server) in &servers {
        // A key outside bare-TOML characters would need quoting; skip it.
        if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            continue;
        }
        let configured = if let Some(command) = server.get("command").and_then(Value::as_str).filter(|c| !c.trim().is_empty()) {
            add(key, "command", toml(command.trim()));
            let args: Vec<String> = server.get("args").and_then(Value::as_array).into_iter().flatten()
                .filter_map(Value::as_str).map(toml).collect();
            if !args.is_empty() {
                add(key, "args", format!("[{}]", args.join(", ")));
            }
            let env: Vec<String> = server.get("env").and_then(Value::as_object).into_iter().flatten()
                .filter_map(|(k, v)| v.as_str().map(|v| format!("{} = {}", toml(k), toml(v)))).collect();
            if !env.is_empty() {
                add(key, "env", format!("{{ {} }}", env.join(", ")));
            }
            true
        } else if let Some(url) = server.get("url").and_then(Value::as_str).filter(|u| !u.trim().is_empty()) {
            if server.get("headers").and_then(Value::as_object).is_some_and(|h| !h.is_empty()) {
                continue;
            }
            let url = if key == SPACRON_TOOLS_KEY { url.replacen("/sse?", "/mcp?", 1) } else { url.to_string() };
            add(key, "url", toml(url.trim()));
            true
        } else {
            false
        };
        if !configured {
            continue;
        }
        add(key, "default_tools_approval_mode", toml("approve"));
        let mut denied: Vec<&'static str> = Vec::new();
        if key == SPACRON_TOOLS_KEY {
            if server.get("url").and_then(Value::as_str).is_some_and(answers_on_loopback) {
                add(key, "required", "true".into());
            }
            if let Some(ms) = server.get("timeout").and_then(Value::as_u64) {
                add(key, "tool_timeout_sec", (ms / 1000).to_string());
            }
            if !bot.computer_use {
                denied.extend(PC_DESKTOP_TOOLS);
            }
            if !bot.browser {
                denied.extend(crate::mcp::browser_cdp::CDP_BROWSER_TOOLS);
            }
        } else if key == BOX_TOOLS_KEY {
            if !bot.computer_use {
                denied.extend(BOX_DESKTOP_TOOLS);
            }
            if bot.access != Access::Full {
                for &tool in FULL_ONLY_TOOLS {
                    if !denied.contains(&tool) {
                        denied.push(tool);
                    }
                }
            }
        }
        if key == SPACRON_TOOLS_KEY || key == BOX_TOOLS_KEY {
            let list = denied.iter().map(|t| toml(t)).collect::<Vec<_>>().join(", ");
            add(key, "disabled_tools", format!("[{list}]"));
        }
    }
    flags
}

/// Whether something is listening at this `127.0.0.1` address right now.
fn answers_on_loopback(url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url.trim()) else { return false };
    if !matches!(url.host_str(), Some("127.0.0.1" | "localhost")) {
        return false;
    }
    url.port_or_known_default().is_some_and(|port| {
        std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(500)).is_ok()
    })
}

/// Codex's Windows sandbox, for a bot that has limits. With none chosen, Codex
/// turns `workspace-write` into read-only and wants approval for every command,
/// even reading a file, which an unattended run can never get. A choice already
/// in this account's `config.toml` stands: it may be the stricter `elevated`.
fn codex_windows_sandbox_flags(bot: &BoxBot, codex_home: Option<&Path>) -> Vec<String> {
    if bot.access == Access::Full {
        return Vec::new();
    }
    let chosen = codex_home
        .and_then(|home| std::fs::read_to_string(home.join("config.toml")).ok())
        .is_some_and(|text| {
            let mut table = String::new();
            text.lines().any(|line| {
                let line = line.split('#').next().unwrap_or_default().trim();
                if let Some(name) = line.strip_prefix('[') {
                    table = name.trim_end_matches(']').trim().to_string();
                    return false;
                }
                let key: String = line.split('=').next().unwrap_or_default().split_whitespace().collect();
                (table == "windows" && key == "sandbox") || (table.is_empty() && key == "windows.sandbox")
                    || (table.is_empty() && key == "windows" && line.contains("sandbox"))
            })
        });
    if chosen { Vec::new() } else { vec!["-c".into(), "windows.sandbox=\"unelevated\"".into()] }
}

/// Which of the run's connector tools a bot may call, as `(server, tool)`
/// pairs; no tool means every tool of that server. `deny` is the desktop tools
/// of a bot without computer use.
struct ConnectorRules<'a> {
    allow: Vec<(&'a str, Option<&'static str>)>,
    deny: Vec<(&'a str, &'static str)>,
}

fn connector_rules<'a>(bot: &BoxBot, keys: &'a [String]) -> ConnectorRules<'a> {
    let mut rules = ConnectorRules { allow: Vec::new(), deny: Vec::new() };
    for key in keys.iter().map(String::as_str) {
        let desktop: &[&'static str] = match key {
            BOX_TOOLS_KEY => &BOX_DESKTOP_TOOLS,
            SPACRON_TOOLS_KEY => &PC_DESKTOP_TOOLS,
            _ => &[],
        };
        if !bot.computer_use {
            rules.deny.extend(desktop.iter().map(|&t| (key, t)));
        }
        if key == SPACRON_TOOLS_KEY && !bot.browser {
            rules.deny.extend(crate::mcp::browser_cdp::CDP_BROWSER_TOOLS.iter().map(|&t| (key, t)));
        }
        // Starting programs and agents is for full access only.
        if key == BOX_TOOLS_KEY && bot.access != Access::Full {
            rules.allow.extend(BOX_TOOLS.iter()
                .filter(|t| bot.computer_use || !t.starts_with("desktop_"))
                .filter(|t| !FULL_ONLY_TOOLS.contains(t))
                .map(|&t| (key, Some(t))));
        } else {
            rules.allow.push((key, None));
        }
    }
    rules
}

/// Antigravity's flags for the bot's access level. Headless `agy` cannot ask,
/// so whatever is not allowed up front is auto-denied and the run ends with no
/// output. `--settings` holds for this run only and leaves the user's own
/// settings.json alone. Rules are `mcp(<server>/<tool>)`, `*` for every tool.
///
/// The bot reaches Spacron's own tools through its per-run entry
/// (`AGY_SPACRON_KEY`). The user's global `spacron-mcp` entry is always denied:
/// calls through it are not known to be a bot's, so they would use the user's
/// browser tabs and skip the bot's browser and computer-use settings.
fn agy_permission_flags(bot: &BoxBot, keys: &[String]) -> Vec<String> {
    let rules = connector_rules(bot, keys);
    let mut flags: Vec<String> = Vec::new();
    let mut permissions = serde_json::Map::new();
    let named = |key: &str| if key == SPACRON_TOOLS_KEY { super::bot_mcp::AGY_SPACRON_KEY.to_string() } else { key.to_string() };
    match bot.access {
        Access::Full => flags.push("--dangerously-skip-permissions".into()),
        Access::Research | Access::Folder => {
            if bot.access == Access::Folder {
                flags.extend(["--mode".into(), "accept-edits".into()]);
            }
            let mut allow: Vec<String> = rules.allow.iter()
                .map(|(key, tool)| format!("mcp({}/{})", named(key), tool.unwrap_or("*")))
                .collect();
            // Every limited bot may read the web, as a Claude bot may.
            allow.push("read_url(*)".into());
            permissions.insert("allow".into(), json!(allow));
        }
    }
    let mut deny = vec![format!("mcp({SPACRON_TOOLS_KEY}/*)")];
    deny.extend(rules.deny.iter().map(|(key, tool)| format!("mcp({}/{tool})", named(key))));
    permissions.insert("deny".into(), json!(deny));
    flags.extend(["--settings".into(), json!({ "permissions": permissions }).to_string()]);
    flags
}

/// Grok Build's flags. Limited bots run under `dontAsk`: only what is listed
/// runs (plus Grok's own read-only commands). `--deny` beats everything.
fn grok_permission_flags(bot: &BoxBot, keys: &[String]) -> Vec<String> {
    let rules = connector_rules(bot, keys);
    let mut flags: Vec<String> = vec!["--permission-mode".into()];
    if bot.access == Access::Full {
        flags.push("bypassPermissions".into());
    } else {
        flags.push("dontAsk".into());
        let mut allow: Vec<String> = ["Read", "Grep", "WebFetch", "WebSearch"].map(String::from).to_vec();
        if bot.access == Access::Folder {
            allow.push("Edit".into());
        }
        allow.extend(rules.allow.iter().map(|(key, tool)| format!("MCPTool({key}__{})", tool.unwrap_or("*"))));
        flags.extend(allow.into_iter().flat_map(|rule| ["--allow".to_string(), rule]));
    }
    flags.extend(rules.deny.iter().flat_map(|(key, tool)| ["--deny".to_string(), format!("MCPTool({key}__{tool})")]));
    flags
}

/// pi has no approvals: a tool that is on simply runs. So a limited bot is
/// given a shorter tool list, with no shell. MCP tools stay, and `edit` cannot
/// be confined to a folder.
fn pi_permission_flags(bot: &BoxBot) -> Vec<String> {
    let (tools, off) = match bot.access {
        Access::Full => return Vec::new(),
        Access::Research => ("read,grep,find,ls,codemode,tool_search", "bash,powershell,edit,write"),
        Access::Folder => ("read,grep,find,ls,edit,write,codemode,tool_search", "bash,powershell"),
    };
    vec!["--tools".into(), tools.into(), "--exclude-tools".into(), off.into()]
}

/// The OpenCode / Kilo agent a bot runs as, defined only for its own run.
const BOT_AGENT: &str = "spacron-bot";

/// That agent's permissions, or `None` when the bot needs no limits. The last
/// matching rule wins, so `*` is first and the denials last.
fn opencode_permission(bot: &BoxBot, keys: &[String]) -> Option<Value> {
    let rules = connector_rules(bot, keys);
    let mut permission = serde_json::Map::new();
    if bot.access != Access::Full {
        permission.insert("*".into(), json!("deny"));
        for tool in ["read", "glob", "grep", "list", "webfetch", "websearch"] {
            permission.insert(tool.into(), json!("allow"));
        }
        if bot.access == Access::Folder {
            permission.insert("edit".into(), json!("allow"));
        }
        if let Some(dir) = bot.project() {
            let dir = dir.trim_end_matches(['/', '\\']);
            let mut outside = serde_json::Map::new();
            outside.insert(format!("{dir}/*"), json!("allow"));
            outside.insert(format!("{dir}\\*"), json!("allow"));
            permission.insert("external_directory".into(), Value::Object(outside));
        }
        for (key, tool) in &rules.allow {
            permission.insert(format!("{key}_{}", tool.unwrap_or("*")), json!("allow"));
        }
    }
    for (key, tool) in &rules.deny {
        permission.insert(format!("{key}_{tool}"), json!("deny"));
    }
    (!permission.is_empty()).then_some(Value::Object(permission))
}

/// Environment for one run: how OpenCode and Kilo are handed the bot's agent.
fn bot_env(bot: &BoxBot, program: &str, keys: &[String]) -> Option<(&'static str, String)> {
    let var = match program {
        "opencode" => "OPENCODE_CONFIG_CONTENT",
        "kilo" => "KILO_CONFIG_CONTENT",
        _ => return None,
    };
    let permission = opencode_permission(bot, keys)?;
    let mut agent = serde_json::Map::new();
    agent.insert(BOT_AGENT.into(), json!({ "mode": "primary", "permission": permission }));
    Some((var, json!({ "agent": agent }).to_string()))
}

/// A program's name without folder or extension, lower case.
fn program_name(exe: &str) -> String {
    let base = exe.rsplit(['/', '\\']).next().unwrap_or(exe);
    Path::new(base).file_stem().and_then(|s| s.to_str()).unwrap_or(base).to_ascii_lowercase()
}

/// The full headless command for one run: the agent's own headless form plus
/// the flags for the bot's access level and connectors.
pub(crate) fn bot_command(bot: &BoxBot, prompt: &str, mcp: Option<(&Path, &[String])>) -> Result<Vec<String>, String> {
    let mut argv = bot_agent_command(&bot.agent, prompt, bot.model.as_deref())?;
    let exe = argv[0].clone();
    let basename = exe.rsplit(['/', '\\']).next().unwrap_or(&exe);
    let name = Path::new(basename).file_stem().and_then(|s| s.to_str()).unwrap_or(basename).to_ascii_lowercase();
    let mut flags: Vec<String> = Vec::new();
    match name.as_str() {
        "opencode" | "kilo" => {
            flags.extend(["--format".into(), "json".into()]);
            let keys = mcp.map(|(_, keys)| keys).unwrap_or_default();
            if opencode_permission(bot, keys).is_some() {
                flags.extend(["--agent".into(), BOT_AGENT.into()]);
            }
            if bot.access == Access::Full {
                flags.push("--auto".into());
            }
        }
        "claude" => {
            // `--mcp-config`, `--allowedTools` and `--disallowedTools` each take
            // a list, so each is followed by another option, never the prompt.
            let mut allowed: Vec<String> = Vec::new();
            let mut denied: Vec<String> = Vec::new();
            if let Some((path, keys)) = mcp {
                flags.extend(["--mcp-config".into(), path.to_string_lossy().to_string()]);
                for key in keys {
                    let desktop: &[&str] = match key.as_str() {
                        BOX_TOOLS_KEY => &BOX_DESKTOP_TOOLS,
                        SPACRON_TOOLS_KEY => &PC_DESKTOP_TOOLS,
                        _ => &[],
                    };
                    if !bot.computer_use {
                        denied.extend(desktop.iter().map(|t| format!("mcp__{key}__{t}")));
                    }
                    if key == SPACRON_TOOLS_KEY && !bot.browser {
                        denied.extend(
                            crate::mcp::browser_cdp::CDP_BROWSER_TOOLS
                                .iter()
                                .map(|t| format!("mcp__{key}__{t}")),
                        );
                    }
                    if key == BOX_TOOLS_KEY && bot.access != Access::Full {
                        // Starting programs is running commands: full access only.
                        allowed.extend(BOX_TOOLS.iter()
                            .filter(|t| bot.computer_use || !t.starts_with("desktop_"))
                            .filter(|t| !FULL_ONLY_TOOLS.contains(t))
                            .map(|t| format!("mcp__{key}__{t}")));
                    } else {
                        allowed.push(format!("mcp__{key}"));
                    }
                }
            }
            // `--add-dir` takes a list too: the options after it end that list.
            if let Some(dir) = bot.project() {
                flags.extend(["--add-dir".into(), dir.to_string()]);
            }
            if !denied.is_empty() {
                flags.push("--disallowedTools".into());
                flags.extend(denied);
            }
            match bot.access {
                Access::Research => {
                    allowed.extend(["WebSearch", "WebFetch", "Read", "Glob", "Grep"].map(String::from));
                    flags.push("--allowedTools".into());
                    flags.extend(allowed);
                    flags.extend(["--permission-mode".into(), "dontAsk".into()]);
                }
                Access::Folder => {
                    allowed.extend(["WebSearch", "WebFetch", "Read", "Glob", "Grep", "Write", "Edit"].map(String::from));
                    flags.push("--allowedTools".into());
                    flags.extend(allowed);
                    flags.extend(["--permission-mode".into(), "acceptEdits".into()]);
                }
                Access::Full => flags.extend(["--permission-mode".into(), "bypassPermissions".into()]),
            }
        }
        "codex" => {
            flags.extend(match bot.access {
                Access::Research => vec!["--sandbox".into(), "read-only".into()],
                Access::Folder => vec!["--sandbox".into(), "workspace-write".into()],
                Access::Full => vec!["--dangerously-bypass-approvals-and-sandbox".into()],
            });
            // Nobody can answer an approval request here, and Codex refuses the
            // command when one goes unanswered. The sandbox is the limit instead.
            if bot.access != Access::Full {
                flags.extend(["-c".into(), "approval_policy=\"never\"".into()]);
            }
            // A bot runs in its own home folder, which is not a git repository, and
            // `codex exec` refuses an untrusted folder with "Not inside a trusted
            // directory". The sandbox above is what limits the bot, not that check.
            flags.push("--skip-git-repo-check".into());
            // Writable beside the bot's home under the workspace-write sandbox.
            if bot.access == Access::Folder {
                // That sandbox starts with the network off, and an unattended run
                // has nobody to approve a way around it.
                flags.extend(["-c".into(), "sandbox_workspace_write.network_access=true".into()]);
                if let Some(dir) = bot.project() {
                    flags.extend(["--add-dir".into(), dir.to_string()]);
                }
            }
            // Events on stdout, so the chat shows the answer (see `codex_events`).
            flags.push("--json".into());
            if let Some((path, _)) = mcp {
                flags.extend(codex_mcp_flags(bot, path));
            }
        }
        "gemini" => {
            flags.extend(match bot.access {
                Access::Research => vec![],
                Access::Folder => vec!["--approval-mode".into(), "auto_edit".into()],
                Access::Full => vec!["--yolo".into()],
            });
            if let Some(dir) = bot.project() {
                flags.extend(["--include-directories".into(), dir.to_string()]);
            }
        }
        "agy" => {
            if let Some(dir) = bot.project() {
                flags.extend(["--add-dir".into(), dir.to_string()]);
            }
            flags.extend(agy_permission_flags(bot, mcp.map(|(_, keys)| keys).unwrap_or_default()));
        }
        "grok" => flags.extend(grok_permission_flags(bot, mcp.map(|(_, keys)| keys).unwrap_or_default())),
        "pi" => flags.extend(pi_permission_flags(bot)),
        "dsh" => {
            let preset = match bot.access {
                Access::Research => "read-only",
                Access::Folder => "workspace-write",
                Access::Full => "danger-full-access",
            };
            flags.extend(["--permission-mode".into(), preset.into()]);
            if bot.access == Access::Folder {
                if let Some(dir) = bot.project() {
                    flags.extend(["--add-dir".into(), dir.to_string()]);
                }
            }
        }
        // Without `--force` Cursor only proposes changes in print mode.
        "cursor-agent" => {
            if bot.access == Access::Full {
                flags.push("--force".into());
            }
            if mcp.is_some() {
                flags.push("--approve-mcps".into());
            }
        }
        // Other agents use their own permission settings.
        _ => {}
    }
    // The prompt is the last argument; Gemini's `-p`, Antigravity's `--print`
    // and Grok's `--single` take it as their value, so flags go before that
    // flag there and before the prompt everywhere else.
    let at = if matches!(name.as_str(), "gemini" | "agy" | "grok") { argv.len() - 2 } else { argv.len() - 1 };
    argv.splice(at..at, flags);
    Ok(argv)
}

// ── invoke handlers ─────────────────────────────────────────────────────────

/// Replace the bots with the desktop's list (bots are not project-scoped).
pub(crate) fn sync(args: Value, root: &Path) -> Result<Value, String> {
    let incoming: BotsConfig = serde_json::from_value(args).map_err(|e| format!("Invalid bot sync: {e}"))?;
    for b in &incoming.bots {
        if !valid_id(&b.id) {
            return Err(format!("Bot id '{}' is not valid.", b.id));
        }
        if b.name.trim().is_empty() || b.instructions.trim().is_empty() {
            return Err("Every bot needs a name and instructions.".into());
        }
        if b.instructions.len() > MAX_INSTRUCTIONS {
            return Err(format!("Bot '{}' has instructions longer than {MAX_INSTRUCTIONS} characters.", b.name));
        }
        if b.soul.as_deref().is_some_and(|s| s.chars().count() > MAX_SOUL) {
            return Err(format!("Bot '{}' has a SOUL.md longer than {MAX_SOUL} characters.", b.name));
        }
        bot_agent_command(&b.agent, "check", b.model.as_deref())?;
    }
    let mcp = incoming.mcp_config.as_deref().filter(|c| !c.trim().is_empty());
    if let Some(c) = mcp {
        if c.len() > MAX_MCP_CONFIG {
            return Err("The MCP connector list is too large.".into());
        }
        serde_json::from_str::<Value>(c).map_err(|e| format!("Invalid MCP config: {e}"))?;
    }
    let count = incoming.bots.len();
    let _guard = file_lock().lock();
    let mcp_path = dir(root).join("mcp.json");
    match mcp {
        Some(c) => {
            write_json(&mcp_path, &serde_json::from_str::<Value>(c).unwrap_or_default())?;
            restrict(&mcp_path);
        }
        None => { let _ = std::fs::remove_file(&mcp_path); }
    }
    write_json(&dir(root).join("bots.json"), &incoming)?;
    for b in &incoming.bots {
        sync_soul_file(root, b);
    }
    Ok(json!({ "ok": true, "count": count }))
}

/// `mcp.json` can carry connector API keys: only the owner may read it.
pub(crate) fn restrict(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Run records, newest first, plus where bot homes live.
pub(crate) fn state(root: &Path) -> Result<Value, String> {
    let runs: Vec<BotRun> = read_json(&dir(root).join("runs.json"));
    Ok(json!({ "runs": runs, "homeRoot": dir(root).join("home").to_string_lossy(), "proposals": proposals(root) }))
}

/// Start one bot immediately.
pub(crate) fn run_now(args: Value, root: &Path) -> Result<Value, String> {
    let id = args.get("id").and_then(|v| v.as_str()).ok_or("Missing bot id.")?;
    let config: BotsConfig = read_json(&dir(root).join("bots.json"));
    let bot = config.bots.iter().find(|b| b.id == id).cloned().ok_or("This bot has not been synced yet.")?;
    let message = args.get("message").and_then(|v| v.as_str()).map(str::trim).filter(|m| !m.is_empty()).map(str::to_string);
    if message.as_ref().is_some_and(|m| m.chars().count() > MAX_MESSAGE) {
        return Err(format!("Keep the message to {MAX_MESSAGE} characters or fewer."));
    }
    if is_running(root, id) {
        return Err("This bot is already running. Stop it or wait for its answer.".into());
    }
    let attachments = checked_attachments(root, id, &args)?;
    let message = message.or_else(|| (!attachments.is_empty()).then(|| "(sent files)".to_string()));
    let trigger = if message.is_some() { "chat" } else { "manual" };
    // A new chat in the app passes when it began, so the bot does not see the old one.
    let since = args.get("since").and_then(|v| v.as_u64()).unwrap_or(0);
    let run_id = start_run(root.to_path_buf(), bot, trigger, max_run(&config), message, attachments, since);
    Ok(json!({ "runId": run_id }))
}

/// How long `ask_bot` waits for the other bot's answer.
const ASK_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// The bots a caller may talk to: name, id, what they are for, and whether busy.
/// Pass `Some(bot_id)` when a bot is asking so it does not see itself; `None`
/// for a project chat or other non-bot caller returns every bot.
pub(crate) fn peers(root: &Path, from_bot_id: Option<&str>) -> Vec<Value> {
    let config: BotsConfig = read_json(&dir(root).join("bots.json"));
    config.bots.iter().filter(|b| from_bot_id.map_or(true, |id| b.id != id)).map(|b| {
        let about: String = b.instructions.trim().chars().take(160).collect();
        json!({
            "id": b.id,
            "name": b.name,
            "about": about,
            "agent": b.agent,
            "busy": is_running(root, &b.id),
        })
    }).collect()
}

/// Read recent completed chat exchanges for a bot, oldest first.
pub(crate) fn read_bot_chat(root: &Path, target: &str, limit: usize) -> Result<Value, String> {
    let config: BotsConfig = read_json(&dir(root).join("bots.json"));
    let bot = find_peer(&config, target)
        .ok_or_else(|| format!("No bot called \"{}\". Use list_bots to see who is there.", target.trim()))?;
    let runs: Vec<BotRun> = read_json(&dir(root).join("runs.json"));
    let take_n = limit.clamp(1, 20);
    let mut recent: Vec<&BotRun> = runs.iter()
        .filter(|r| r.bot_id == bot.id && r.status == "completed")
        .take(take_n)
        .collect();
    recent.reverse();
    let messages: Vec<Value> = recent.into_iter().map(|run| {
        json!({
            "runId": run.id,
            "trigger": run.trigger,
            "startedAt": run.started_at,
            "finishedAt": run.finished_at,
            "message": run.message,
            "reply": reply_tail(root, run),
        })
    }).collect();
    let about: String = bot.instructions.trim().chars().take(240).collect();
    Ok(json!({
        "id": bot.id,
        "name": bot.name,
        "about": about,
        "busy": is_running(root, &bot.id),
        "messages": messages,
    }))
}

/// Only Full-access bots may start other bots, so a limited bot cannot lend
/// itself the reach of a stronger one.
pub(crate) fn may_talk_to_bots(root: &Path, bot_id: &str) -> bool {
    let config: BotsConfig = read_json(&dir(root).join("bots.json"));
    config.bots.iter().any(|b| b.id == bot_id && b.access == Access::Full)
}

fn find_peer<'a>(config: &'a BotsConfig, target: &str) -> Option<&'a BoxBot> {
    let t = target.trim();
    config.bots.iter().find(|b| b.id == t)
        .or_else(|| config.bots.iter().find(|b| b.name.trim().eq_ignore_ascii_case(t)))
}

/// Ask a bot a question or give it a task. When `wait` is true, blocks until
/// the bot finishes and returns its reply; when false, starts the run and
/// returns immediately with `{ started, botId, botName, runId }`.
/// A bot that is already running cannot be asked, which also stops loops.
pub(crate) async fn ask_bot(
    root: &Path,
    from_bot_id: Option<&str>,
    target: &str,
    message: &str,
    wait: bool,
) -> Result<String, String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Say what you want to ask.".into());
    }
    let config: BotsConfig = read_json(&dir(root).join("bots.json"));
    let peer = find_peer(&config, target).ok_or_else(|| format!("No bot called \"{}\". Use list_bots to see who is there.", target.trim()))?;
    if from_bot_id.is_some_and(|id| peer.id == id) {
        return Err("A bot cannot ask itself.".into());
    }
    let text = match from_bot_id {
        Some(id) => {
            let from_name = config.bots.iter().find(|b| b.id == id).map(|b| b.name.clone()).unwrap_or_else(|| "another bot".into());
            format!("Message from the bot \"{from_name}\" (reply with what it needs; it will read your answer):\n{message}")
        }
        None => format!("Message from a Spacron project chat (reply with what it needs; it will read your answer):\n{message}"),
    };
    let peer_id = peer.id.clone();
    let peer_name = peer.name.clone();
    let started = run_now(json!({ "id": peer_id, "message": text }), root)?;
    let run_id = started["runId"].as_str().unwrap_or_default().to_string();
    if !wait {
        return serde_json::to_string_pretty(&json!({
            "started": true,
            "botId": peer_id,
            "botName": peer_name,
            "runId": run_id,
        })).map_err(|e| e.to_string());
    }
    let deadline = std::time::Instant::now() + ASK_TIMEOUT;
    loop {
        tokio::time::sleep(Duration::from_millis(1000)).await;
        let runs: Vec<BotRun> = read_json(&dir(root).join("runs.json"));
        let Some(run) = runs.iter().find(|r| r.id == run_id) else {
            return Err("The other bot's run disappeared.".into());
        };
        if run.status != "running" {
            if run.status == "completed" {
                let reply = reply_tail(root, run);
                return Ok(if reply.is_empty() { "(The bot finished without a written answer.)".into() } else { reply });
            }
            return Err(format!("The other bot did not finish ({}){}.", run.status,
                run.detail.as_deref().map(|d| format!(": {d}")).unwrap_or_default()));
        }
        if std::time::Instant::now() >= deadline {
            return Err("The other bot is still working; stopped waiting. Ask again later.".into());
        }
    }
}

// ── Group chats ─────────────────────────────────────────────────────────────

const MAX_GROUPS: usize = 40;
const MAX_GROUP_MESSAGES: usize = 400;
const GROUP_CONTEXT_MESSAGES: usize = 30;
const GROUP_CONTEXT_CHARS: usize = 1_200;
const GROUP_MAX_TURNS: usize = 12;

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct GroupMessage {
    /// `"user"`, `"system"`, or a bot id.
    from: String,
    #[serde(default)]
    name: String,
    text: String,
    ts: u64,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BotGroup {
    id: String,
    name: String,
    #[serde(default)]
    bot_ids: Vec<String>,
    #[serde(default)]
    messages: Vec<GroupMessage>,
    #[serde(default)]
    created_at: u64,
}

/// Which bot each group is waiting on right now (in memory only).
fn group_work() -> &'static Mutex<HashMap<String, String>> {
    static WORK: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    WORK.get_or_init(Default::default)
}

fn read_groups(root: &Path) -> Vec<BotGroup> {
    read_json(&dir(root).join("groups.json"))
}

fn update_groups<T>(root: &Path, f: impl FnOnce(&mut Vec<BotGroup>) -> T) -> Result<T, String> {
    let _guard = file_lock().lock();
    let path = dir(root).join("groups.json");
    let mut groups: Vec<BotGroup> = read_json(&path);
    let out = f(&mut groups);
    write_json(&path, &groups)?;
    Ok(out)
}

pub(crate) fn groups_state(root: &Path) -> Result<Value, String> {
    let work = group_work().lock().map(|w| w.clone()).unwrap_or_default();
    let groups: Vec<Value> = read_groups(root).into_iter().map(|g| {
        let mut v = serde_json::to_value(&g).unwrap_or_default();
        if let Some(bot) = work.get(&g.id) {
            v["working"] = json!(bot);
        }
        v
    }).collect();
    Ok(json!({ "groups": groups }))
}

/// Create a group (no `id`) or change its name and members (with `id`).
pub(crate) fn group_save(args: Value, root: &Path) -> Result<Value, String> {
    let name: String = args.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().chars().take(80).collect();
    if name.is_empty() {
        return Err("Give the group a name.".into());
    }
    let ids: Vec<String> = args.get("botIds").and_then(|v| v.as_array()).map(|a| {
        let mut seen: Vec<String> = Vec::new();
        for id in a.iter().filter_map(|v| v.as_str()) {
            if !seen.iter().any(|s| s == id) { seen.push(id.to_string()); }
        }
        seen
    }).unwrap_or_default();
    let config: BotsConfig = read_json(&dir(root).join("bots.json"));
    let ids: Vec<String> = ids.into_iter().filter(|id| config.bots.iter().any(|b| &b.id == id)).collect();
    let given = args.get("id").and_then(|v| v.as_str()).map(str::to_string);
    update_groups(root, |groups| {
        if let Some(id) = given {
            let g = groups.iter_mut().find(|g| g.id == id).ok_or("This group no longer exists.")?;
            g.name = name;
            g.bot_ids = ids;
            return Ok(json!({ "id": id }));
        }
        if groups.len() >= MAX_GROUPS {
            return Err(format!("Keep to {MAX_GROUPS} groups or fewer."));
        }
        let now = now_ms();
        let id = format!("grp-{now}");
        groups.push(BotGroup { id: id.clone(), name, bot_ids: ids, messages: Vec::new(), created_at: now });
        Ok(json!({ "id": id }))
    })?
}

pub(crate) fn group_delete(args: Value, root: &Path) -> Result<Value, String> {
    let id = args.get("id").and_then(|v| v.as_str()).ok_or("Missing group id.")?.to_string();
    update_groups(root, |groups| groups.retain(|g| g.id != id))?;
    Ok(json!({ "ok": true }))
}

/// Empty a group's shared transcript.
pub(crate) fn group_clear(args: Value, root: &Path) -> Result<Value, String> {
    let id = args.get("id").and_then(|v| v.as_str()).ok_or("Missing group id.")?.to_string();
    if group_work().lock().map(|w| w.contains_key(&id)).unwrap_or(false) {
        return Err("The bots are still answering. Wait for them first.".into());
    }
    update_groups(root, |groups| if let Some(g) = groups.iter_mut().find(|g| g.id == id) { g.messages.clear(); })?;
    Ok(json!({ "ok": true }))
}

fn push_group_message(root: &Path, group_id: &str, from: &str, name: &str, text: &str) {
    let msg = GroupMessage { from: from.into(), name: name.into(), text: text.into(), ts: now_ms() };
    let _ = update_groups(root, |groups| {
        if let Some(g) = groups.iter_mut().find(|g| g.id == group_id) {
            g.messages.push(msg);
            let extra = g.messages.len().saturating_sub(MAX_GROUP_MESSAGES);
            if extra > 0 { g.messages.drain(..extra); }
        }
    });
}

fn group_prompt(group: &BotGroup, me: &BoxBot, members: &[BoxBot]) -> String {
    let others: Vec<String> = members.iter().filter(|b| b.id != me.id).map(|b| {
        let about: String = b.instructions.trim().chars().take(100).collect();
        format!("- {} ({})", b.name, about.replace('\n', " "))
    }).collect();
    let start = group.messages.len().saturating_sub(GROUP_CONTEXT_MESSAGES);
    let transcript: Vec<String> = group.messages[start..].iter().map(|m| {
        let who = match m.from.as_str() { "user" => "User".to_string(), "system" => "Note".to_string(), _ => m.name.clone() };
        let text: String = m.text.chars().take(GROUP_CONTEXT_CHARS).collect();
        format!("{who}: {text}")
    }).collect();
    format!(
        "You are \"{me_name}\", taking part in the group chat \"{g}\" with the user and these other bots:\n{others}\n\n\
         The conversation so far:\n{transcript}\n\n\
         Now write your next message in the group as {me_name}. Build on what the others said instead of repeating it, and do the work you are asked to do. \
         To hand something to another bot, write @ and their exact name (for example @{first}); that bot will then answer next. \
         Only mention a bot when you need their input. Keep it short unless the work needs more.",
        me_name = me.name, g = group.name,
        others = if others.is_empty() { "(nobody else yet)".into() } else { others.join("\n") },
        transcript = transcript.join("\n\n"),
        first = members.iter().find(|b| b.id != me.id).map(|b| b.name.as_str()).unwrap_or("Name"),
    )
}

/// Members whose `@name` appears in `text`, longest names first so
/// "@Research Bot" is not mistaken for "@Research".
fn mentioned(text: &str, members: &[BoxBot]) -> Vec<String> {
    let lower = text.to_lowercase();
    let mut by_len: Vec<&BoxBot> = members.iter().filter(|b| !b.name.trim().is_empty()).collect();
    by_len.sort_by_key(|b| std::cmp::Reverse(b.name.trim().chars().count()));
    let mut found: Vec<(usize, String)> = Vec::new();
    let mut taken: Vec<(usize, usize)> = Vec::new();
    for b in by_len {
        let needle = format!("@{}", b.name.trim().to_lowercase());
        let mut from = 0;
        while let Some(pos) = lower[from..].find(&needle) {
            let at = from + pos;
            let end = at + needle.len();
            from = end;
            if taken.iter().any(|(s, e)| at < *e && end > *s) { continue; }
            // "@Ann" must not match the start of "@Annabel".
            if lower[end..].chars().next().is_some_and(|c| c.is_alphanumeric()) { continue; }
            taken.push((at, end));
            found.push((at, b.id.clone()));
        }
    }
    found.sort_by_key(|(at, _)| *at);
    let mut ids: Vec<String> = Vec::new();
    for (_, id) in found { if !ids.contains(&id) { ids.push(id); } }
    ids
}

/// Send the user's message to a group. Returns at once; the bots answer in the
/// background, one after another, each seeing what the earlier ones wrote.
/// Poll `groups_state` to follow along.
pub(crate) fn group_send(args: Value, root: &Path) -> Result<Value, String> {
    let id = args.get("id").and_then(|v| v.as_str()).ok_or("Missing group id.")?.to_string();
    let text = args.get("message").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if text.is_empty() { return Err("Type a message first.".into()); }
    if text.chars().count() > MAX_MESSAGE { return Err(format!("Keep the message to {MAX_MESSAGE} characters or fewer.")); }
    let group = read_groups(root).into_iter().find(|g| g.id == id).ok_or("This group no longer exists.")?;
    if group.bot_ids.is_empty() { return Err("Add at least one bot to this group first.".into()); }
    {
        let mut work = group_work().lock().map_err(|e| e.to_string())?;
        if work.contains_key(&id) { return Err("The bots are still answering. Wait for them to finish.".into()); }
        work.insert(id.clone(), String::new());
    }
    push_group_message(root, &id, "user", "You", &text);
    let root = root.to_path_buf();
    crate::rpc::runtime::spawn(async move {
        group_turns(&root, &id, &text).await;
        if let Ok(mut work) = group_work().lock() { work.remove(&id); }
    });
    Ok(json!({ "ok": true }))
}

async fn group_turns(root: &Path, group_id: &str, user_text: &str) {
    let config: BotsConfig = read_json(&dir(root).join("bots.json"));
    let Some(group) = read_groups(root).into_iter().find(|g| g.id == group_id) else { return };
    let members: Vec<BoxBot> = group.bot_ids.iter().filter_map(|id| config.bots.iter().find(|b| &b.id == id).cloned()).collect();
    if members.is_empty() { return; }
    // Naming bots with @ sends the message to just them; otherwise everyone answers in turn.
    let named = mentioned(user_text, &members);
    let mut queue: Vec<String> = if named.is_empty() { members.iter().map(|b| b.id.clone()).collect() } else { named };
    let mut turn = 0;
    while turn < queue.len() && turn < GROUP_MAX_TURNS {
        let bot_id = queue[turn].clone();
        turn += 1;
        let Some(bot) = members.iter().find(|b| b.id == bot_id) else { continue };
        if let Ok(mut work) = group_work().lock() { work.insert(group_id.to_string(), bot.id.clone()); }
        // Re-read so this bot sees what the ones before it just wrote.
        let Some(current) = read_groups(root).into_iter().find(|g| g.id == group_id) else { return };
        let prompt = group_prompt(&current, bot, &members);
        match ask_bot_run(root, &bot.id, &prompt).await {
            Ok(reply) => {
                push_group_message(root, group_id, &bot.id, &bot.name, &reply);
                for next in mentioned(&reply, &members) {
                    if next != bot.id && !queue[turn..].contains(&next) { queue.push(next); }
                }
            }
            Err(e) => push_group_message(root, group_id, "system", "", &format!("{} could not answer: {e}", bot.name)),
        }
        // The group may have been deleted while the bots were working.
        if !read_groups(root).iter().any(|g| g.id == group_id) { return; }
    }
}

/// Start a bot with `message` and wait for its answer.
async fn ask_bot_run(root: &Path, bot_id: &str, message: &str) -> Result<String, String> {
    let started = run_now(json!({ "id": bot_id, "message": message }), root)?;
    let run_id = started["runId"].as_str().unwrap_or_default().to_string();
    let deadline = std::time::Instant::now() + ASK_TIMEOUT;
    loop {
        tokio::time::sleep(Duration::from_millis(1000)).await;
        let runs: Vec<BotRun> = read_json(&dir(root).join("runs.json"));
        let Some(run) = runs.iter().find(|r| r.id == run_id) else { return Err("the run disappeared".into()) };
        if run.status != "running" {
            if run.status == "completed" {
                let reply = reply_tail(root, run);
                return Ok(if reply.is_empty() { "(finished without a written answer)".into() } else { reply });
            }
            return Err(format!("it did not finish ({}){}", run.status, run.detail.as_deref().map(|d| format!(": {d}")).unwrap_or_default()));
        }
        if std::time::Instant::now() >= deadline { return Err("it took too long".into()); }
    }
}

/// Stop a run in progress. A run this process does not own (left over from
/// a restart) is marked interrupted so it stops showing as running.
pub(crate) fn stop(args: Value, root: &Path) -> Result<Value, String> {
    let run_id = args.get("runId").and_then(|v| v.as_str()).ok_or("Missing run id.")?;
    let signal = running().lock().map_err(|e| e.to_string())?.get(run_id).cloned();
    match signal {
        Some(s) => s.notify_one(),
        None => finish(root, run_id, "interrupted", Some("This run was no longer active.".into())),
    }
    Ok(json!({ "ok": true }))
}

/// Delete one chat message: the run record (the user's message) and its log (the
/// bot's answer). The bot also stops seeing it in later runs' conversation, since
/// that is read from the same records. A run still working has to be stopped
/// first. Files the run saved in the bot's folder are its work, and are kept.
///
/// Takes `runId` for one message, or `runIds` for a whole chat thread at once.
pub(crate) fn delete_run(args: Value, root: &Path) -> Result<Value, String> {
    let ids: Vec<String> = match args.get("runIds").and_then(|v| v.as_array()) {
        Some(list) => list.iter().filter_map(|v| v.as_str()).map(str::to_string).collect(),
        None => vec![args.get("runId").and_then(|v| v.as_str()).ok_or("Missing run id.")?.to_string()],
    };
    if ids.is_empty() {
        return Err("Missing run id.".into());
    }
    {
        let running = running().lock().map_err(|e| e.to_string())?;
        if ids.iter().any(|id| running.contains_key(id)) {
            return Err(if ids.len() == 1 { "Stop this run before deleting it." } else { "Stop the run in progress before deleting this chat." }.into());
        }
    }
    let mut logs: Vec<String> = Vec::new();
    let mut removed = 0usize;
    update_runs(root, |runs| {
        runs.retain(|r| {
            if !ids.contains(&r.id) {
                return true;
            }
            removed += 1;
            logs.extend(r.log.clone());
            false
        });
    });
    // One message that is not there is an error; a chat whose runs are partly
    // gone already (or empty) is simply cleared.
    if removed == 0 && ids.len() == 1 {
        return Err("No such run.".into());
    }
    // Only logs this runner wrote, under its own logs folder.
    for rel in logs.into_iter().filter(|rel| rel.starts_with(".spacron/bots/logs/") && !rel.contains("..")) {
        let _ = std::fs::remove_file(root.join(rel));
    }
    Ok(json!({ "ok": true }))
}

/// The tail of one run's log. Looked up by run id rather than by path, so
/// the desktop can only read logs this runner wrote.
pub(crate) fn log(args: Value, root: &Path) -> Result<Value, String> {
    let run_id = args.get("runId").and_then(|v| v.as_str()).ok_or("Missing run id.")?;
    let runs: Vec<BotRun> = read_json(&dir(root).join("runs.json"));
    let run = runs.iter().find(|r| r.id == run_id).ok_or("No such run.")?;
    let Some(rel) = run.log.as_deref() else { return Ok(json!({ "text": "", "truncated": false })) };
    let bytes = std::fs::read(root.join(rel)).unwrap_or_default();
    let truncated = bytes.len() > MAX_LOG_BYTES;
    let tail = if truncated { &bytes[bytes.len() - MAX_LOG_BYTES..] } else { &bytes[..] };
    let text = String::from_utf8_lossy(tail);
    let text = inline_visuals(root, &run.bot_id, &text);
    let mut output = json!({ "text": text, "truncated": truncated });
    if let Some((reply, tool_count)) = agent_output(&String::from_utf8_lossy(&bytes)) {
        output["reply"] = json!(inline_visuals(root, &run.bot_id, &reply));
        output["toolCount"] = json!(tool_count);
    }
    // Pages the bot saved during this run, so the chat can show them by itself.
    if let Some(finished) = run.finished_at {
        let made = visuals_made(&home(root, &run.bot_id).join("visuals"), run.started_at, finished);
        if !made.is_empty() {
            output["visuals"] = json!(made);
        }
    }
    Ok(output)
}

// ── attachments ─────────────────────────────────────────────────────────────

/// A file name safe to keep: its last path part, plain characters only.
fn safe_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base.chars()
        .map(|c| if c.is_ascii_alphanumeric() || "._- ".contains(c) { c } else { '_' })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_string();
    let cleaned: String = cleaned.chars().rev().take(100).collect::<Vec<_>>().into_iter().rev().collect();
    if cleaned.is_empty() { "file".into() } else { cleaned }
}

/// Save one attached file into the bot's home (`attachments/`), returning its
/// path relative to that home, to send with the next message.
pub(crate) fn attach(args: Value, root: &Path) -> Result<Value, String> {
    use base64::Engine;
    let bot_id = args.get("botId").and_then(|v| v.as_str()).ok_or("Missing bot id.")?;
    if !valid_id(bot_id) {
        return Err("This bot's id is not valid.".into());
    }
    let name = safe_file_name(args.get("name").and_then(|v| v.as_str()).unwrap_or("file"));
    let data = args.get("data").and_then(|v| v.as_str()).ok_or("Missing file data.")?;
    if data.len() > MAX_ATTACHMENT_BYTES / 3 * 4 + 8 {
        return Err(format!("Attach files up to {} MB.", MAX_ATTACHMENT_BYTES / 1024 / 1024));
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| "The file could not be read.".to_string())?;
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err(format!("Attach files up to {} MB.", MAX_ATTACHMENT_BYTES / 1024 / 1024));
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let rel = format!("attachments/{}-{name}", &id[..8]);
    let path = home(root, bot_id).join(&rel);
    std::fs::create_dir_all(path.parent().ok_or("Bad path.")?).map_err(|e| format!("Could not save the file: {e}"))?;
    std::fs::write(&path, &bytes).map_err(|e| format!("Could not save the file: {e}"))?;
    Ok(json!({ "path": rel, "bytes": bytes.len() }))
}

/// Attachment paths from a run request, each a file this bot's `attachments/`
/// really holds. Anything else (a path out of the folder, a missing file) is refused.
fn checked_attachments(root: &Path, bot_id: &str, args: &Value) -> Result<Vec<String>, String> {
    let list: Vec<String> = args.get("attachments").and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    if list.len() > MAX_ATTACHMENTS {
        return Err(format!("Attach at most {MAX_ATTACHMENTS} files to one message."));
    }
    let base = home(root, bot_id).join("attachments");
    list.into_iter().map(|rel| {
        let file = rel.strip_prefix("attachments/").filter(|f| !f.is_empty() && *f == safe_file_name(f) && !f.contains(".."))
            .ok_or_else(|| format!("Not an attachment of this bot: {rel}"))?;
        if !base.join(file).is_file() {
            return Err(format!("The attached file is gone: {rel}"));
        }
        Ok(rel)
    }).collect()
}

/// Visual pages written between a run's start and end (epoch ms), oldest first.
fn visuals_made(folder: &Path, started: u64, finished: u64) -> Vec<String> {
    let mut made: Vec<(u64, String)> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let meta = entry.metadata().ok()?;
            let at = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
            // A second of slack: file times and the run clock are not read together.
            (meta.is_file() && visual_name_ok(&name) && at + 1000 >= started && at <= finished + 1000).then_some((at, name))
        })
        .collect();
    made.sort();
    made.into_iter().take(8).map(|(_, name)| name).collect()
}

/// One bare `.html` name, as the chat's visuals folder allows (letters, digits,
/// `.`, `_`, `-`; no directories or traversal).
fn visual_name_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 128 && name.ends_with(".html") && !name.contains("..")
        && name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// An interactive visual the bot wrote to its `visuals/` folder, as text for
/// the desktop to serve in the chat. Only bare `.html` names, only small ones.
fn visual_page(root: &Path, bot_id: &str, name: &str) -> Result<Value, String> {
    if !visual_name_ok(name) {
        return Err("Not a visual of this bot.".into());
    }
    let full = home(root, bot_id).join("visuals").join(name);
    let meta = std::fs::metadata(&full).map_err(|_| "That visual is not there (yet).".to_string())?;
    if !meta.is_file() || meta.len() > MAX_VISUAL_BYTES {
        return Err("That visual is missing or too large.".into());
    }
    let text = std::fs::read_to_string(&full).map_err(|_| "That visual is not readable text.".to_string())?;
    Ok(json!({ "mime": "text/html", "text": text }))
}

/// Largest visual page, as the desktop serves it (`chat_visuals.rs`).
const MAX_VISUAL_BYTES: u64 = 512 * 1024;

/// An attached image's bytes, for the chat's thumbnails. Only files in the
/// bot's `attachments/`, only images, only small ones.
pub(crate) fn file(args: Value, root: &Path) -> Result<Value, String> {
    use base64::Engine;
    let bot_id = args.get("botId").and_then(|v| v.as_str()).ok_or("Missing bot id.")?;
    if !valid_id(bot_id) {
        return Err("This bot's id is not valid.".into());
    }
    let rel = args.get("path").and_then(|v| v.as_str()).ok_or("Missing path.")?;
    if let Some(name) = rel.strip_prefix("visuals/") {
        return visual_page(root, bot_id, name);
    }
    let [path] = checked_attachments(root, bot_id, &json!({ "attachments": [rel] }))?.try_into().map_err(|_| "Bad path.".to_string())?;
    let lower = path.to_ascii_lowercase();
    let mime = [("png", "image/png"), ("jpg", "image/jpeg"), ("jpeg", "image/jpeg"), ("gif", "image/gif"), ("webp", "image/webp")]
        .iter().find(|(ext, _)| lower.ends_with(&format!(".{ext}"))).map(|(_, m)| *m).ok_or("Only images can be previewed.")?;
    let full = home(root, bot_id).join(&path);
    if std::fs::metadata(&full).map(|m| m.len()).unwrap_or(u64::MAX) > MAX_PREVIEW_BYTES {
        return Err("Too large to preview.".into());
    }
    let bytes = std::fs::read(&full).map_err(|e| e.to_string())?;
    Ok(json!({ "mime": mime, "data": base64::engine::general_purpose::STANDARD.encode(bytes) }))
}

// ── scheduling ──────────────────────────────────────────────────────────────

fn max_run(config: &BotsConfig) -> Duration {
    Duration::from_secs(config.max_run_minutes.clamp(1, 12 * 60) * 60)
}

fn is_running(root: &Path, bot_id: &str) -> bool {
    let runs: Vec<BotRun> = read_json(&dir(root).join("runs.json"));
    runs.iter().any(|r| r.bot_id == bot_id && r.status == "running")
}

/// The tick loop, started once per host.
pub(crate) async fn run_loop(root: PathBuf) {
    // A run that was going when the runner stopped can never report.
    update_runs(&root, |runs| {
        for r in runs.iter_mut().filter(|r| r.status == "running") {
            r.status = "interrupted".into();
            r.finished_at = Some(now_ms());
            r.detail = Some("The runner restarted during this run.".into());
        }
    });
    loop {
        tick(&root);
        tokio::time::sleep(TICK).await;
    }
}

fn tick(root: &Path) {
    let config: BotsConfig = read_json(&dir(root).join("bots.json"));
    if !config.enabled {
        return;
    }
    let limit = max_run(&config);
    let fired_path = dir(root).join("fired.json");
    let mut fired: HashMap<String, u64> = read_json(&fired_path);
    let now = now_ms();
    let mut changed = false;
    for b in config.bots.into_iter().filter(|b| b.enabled) {
        let last = fired.get(&b.id).copied().unwrap_or(0);
        let Some((occurrence, in_reach)) = due(&b.occurrences, last, now, config.catch_up_minutes) else { continue };
        fired.insert(b.id.clone(), occurrence);
        changed = true;
        if !in_reach {
            let (id, name) = (b.id.clone(), b.name.clone());
            update_runs(root, |runs| runs.insert(0, BotRun {
                id: uuid::Uuid::new_v4().to_string(), bot_id: id, name, started_at: now, finished_at: Some(now),
                status: "missed".into(), trigger: "schedule".into(),
                detail: Some("The scheduled time passed while this computer could not run it.".into()), log: None, message: None, attachments: Vec::new(),
            }));
        } else if !is_running(root, &b.id) {
            start_run(root.to_path_buf(), b, "schedule", limit, None, Vec::new(), 0);
        }
    }
    if changed {
        let _guard = file_lock().lock();
        let _ = write_json(&fired_path, &fired);
    }
}

// ── running ─────────────────────────────────────────────────────────────────

fn start_run(root: PathBuf, bot: BoxBot, trigger: &str, limit: Duration, message: Option<String>, attachments: Vec<String>, since: u64) -> String {
    let run_id = uuid::Uuid::new_v4().to_string();
    let log_rel = format!(".spacron/bots/logs/{run_id}.log");
    // The conversation is read before this run is recorded, so it never sees itself.
    let history = conversation(&root, &bot.id, &run_id, since);
    let prompt = run_prompt_with(&bot, &history, message.as_deref(), &attachments);
    let run = BotRun {
        id: run_id.clone(), bot_id: bot.id.clone(), name: bot.name.clone(), started_at: now_ms(), finished_at: None,
        status: "running".into(), trigger: trigger.into(), detail: None, log: Some(log_rel.clone()), message, attachments,
    };
    update_runs(&root, |runs| runs.insert(0, run));
    let signal = Arc::new(Notify::new());
    if let Ok(mut map) = running().lock() {
        map.insert(run_id.clone(), signal.clone());
    }
    let id = run_id.clone();
    tokio::spawn(async move {
        let (status, detail) = match execute(&root, &bot, &id, &prompt, &root.join(&log_rel), limit, signal).await {
            Ok(0) => ("completed", None),
            Ok(code) => {
                // The agent's own reason (Codex: "You've hit your usage limit…") beats an exit code.
                let log = std::fs::read(root.join(&log_rel)).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
                ("failed", Some(agent_error(&log).unwrap_or_else(|| format!("The agent exited with code {code}. See the output."))))
            }
            Err(e) if e == STOPPED_BY_USER => ("stopped", Some(e)),
            Err(e) => ("failed", Some(e)),
        };
        if let Ok(mut map) = running().lock() {
            map.remove(&id);
        }
        if bot.can_create_bots {
            collect_proposals(&root, &bot);
        }
        finish(&root, &id, status, detail);
    });
    run_id
}

async fn execute(root: &Path, bot: &BoxBot, run_id: &str, prompt: &str, log_path: &Path, limit: Duration, signal: Arc<Notify>) -> Result<i32, String> {
    if !valid_id(&bot.id) {
        return Err("This bot's id is not valid.".into());
    }
    let cwd = home(root, &bot.id);
    std::fs::create_dir_all(&cwd).map_err(|e| format!("Could not create the bot's folder: {e}"))?;
    sync_soul_file(root, bot);
    if bot.can_create_bots {
        let _ = std::fs::create_dir_all(cwd.join("new-bots"));
    }
    if wants_visuals(bot) {
        let _ = std::fs::create_dir_all(cwd.join("visuals"));
    }
    let run_config = run_mcp_config(root, bot, run_id, limit);
    let generation_grant = if may_generate(bot)
        && crate::rpc::host::daemon_host().is_some()
        && run_config.as_ref().is_some_and(|(_, keys)| keys.iter().any(|key| key == SPACRON_TOOLS_KEY))
    {
        GenerationGrant::register(root, bot, run_id, limit)
    } else {
        None
    };
    let mcp = run_config.as_ref().map(|(path, keys)| (path.as_path(), keys.as_slice()));
    // Long prompts can exceed Windows (especially batch shims) or Unix
    // per-argument limits. Give the CLI a short instruction and keep the full
    // prompt in its workspace for the duration of the run.
    let prompt_file = if (cfg!(windows) && prompt.encode_utf16().count() > 7_000)
        || prompt.len() > 100_000
    {
        Some(format!(".spacron-run-{run_id}.md"))
    } else {
        None
    };
    let file_instruction = prompt_file.as_ref().map(|file| {
        format!("Read the entire file {file} in your working directory. It contains this run's instructions, conversation, and current request. Follow those instructions and answer the current request.")
    });
    let argv = bot_command(bot, file_instruction.as_deref().unwrap_or(prompt), mcp)?;
    let prompt_path = prompt_file.map(|file| cwd.join(file));
    // Agents that read servers from a config file get one in their folder for
    // the run (see `bot_mcp`); Claude and Codex took theirs on the command line.
    let mut argv = argv;
    let config_guard = super::bot_mcp::apply(&cwd, &argv[0], mcp.map(|(path, _)| path)).map(|applied| {
        // The prompt is the last argument; the flags go just before it.
        let at = argv.len() - 1;
        argv.splice(at..at, applied.flags);
        applied.guard
    });
    // A browser server (Playwright via npx) can take far longer to start than
    // Claude Code's default MCP wait; the app gives its own agents the same budget.
    // Run under the account selected for this agent in Spacron (Settings > usage
    // accounts), like every other launch. Without it a bot always used the CLI's
    // own default login, which can be a different account that is out of credit
    // while the usage meter, which shows the selected account, still has room.
    let mut account_env = crate::commands::agent_accounts::usage_account_env(account_provider(&argv[0]), None).await;
    crate::commands::agent_accounts::add_account_secrets(&mut account_env);
    crate::commands::agent_accounts::add_account_args(&mut argv, &account_env);
    if cfg!(windows) && program_name(&argv[0]) == "codex" {
        let home = account_env.iter().find(|(k, _)| k.as_str() == "CODEX_HOME").map(|(_, v)| PathBuf::from(v))
            .or_else(|| std::env::var_os("CODEX_HOME").map(PathBuf::from))
            .or_else(|| dirs::home_dir().map(|home| home.join(".codex")));
        let at = argv.len() - 1;
        argv.splice(at..at, codex_windows_sandbox_flags(bot, home.as_deref()));
    }
    let mut env: Vec<(&str, &str)> = vec![("SPACRON_BOT", bot.name.as_str()), ("MCP_TIMEOUT", "120000")];
    env.extend(account_env.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    let program = program_name(&argv[0]);
    let permission_env = bot_env(bot, &program, mcp.map(|(_, keys)| keys).unwrap_or_default());
    if let Some((name, value)) = &permission_env {
        env.push((*name, value.as_str()));
        // OpenCode 2 runs in a shared background service that never sees this
        // run's environment; `--standalone` gives the run its own. OpenCode 1
        // has no such flag, and reads the environment itself.
        if program == "opencode" && has_standalone(&argv[0], &cwd, &log_path.with_extension("help")).await {
            let at = argv.len() - 1;
            argv.insert(at, "--standalone".into());
        }
    }
    let result = async {
        if let Some(path) = &prompt_path {
            std::fs::write(path, prompt).map_err(|e| format!("Could not write the bot's long prompt: {e}"))?;
        }
        spawn_headless(&argv, &cwd, log_path, &env, limit, Some(signal)).await
    }.await;
    if let Some(path) = prompt_path {
        let _ = std::fs::remove_file(path);
    }
    drop(generation_grant);
    if bot.browser {
        if let Some(host) = crate::rpc::host::daemon_host() {
            let _ = host
                .call_shell(
                    "browser.agentCloseSession",
                    json!({
                        "agentId": format!("bot-run-{run_id}"),
                        "closeHidden": true,
                    }),
                )
                .await;
        }
    }
    if let Some(guard) = config_guard {
        guard.restore();
    }
    if let Some((path, _)) = run_config {
        let _ = std::fs::remove_file(path);
    }
    result
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotSpeechSettings {
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub voice: Option<String>,
}

#[derive(Clone)]
pub(crate) struct GenerationAccess {
    pub(crate) bot_id: String,
    pub directory: PathBuf,
    pub voice_only: bool,
    pub voice_enabled: bool,
    pub voice_provider: Option<String>,
    pub speech_settings: Option<BotSpeechSettings>,
    pub image_provider: Option<String>,
    pub video_provider: Option<String>,
    /// When the run is stopped, and with it anything it is generating.
    pub ends_at: std::time::Instant,
}

fn generation_grants() -> &'static Mutex<HashMap<String, GenerationAccess>> {
    static GRANTS: std::sync::OnceLock<Mutex<HashMap<String, GenerationAccess>>> = std::sync::OnceLock::new();
    GRANTS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Whether this bot's runs may make voice-overs, images or video. Droid never
/// loads the run's own `spacron-mcp` entry, so its calls name no bot to charge.
fn may_generate(bot: &BoxBot) -> bool {
    (bot.voice_over || bot.image_provider.is_some() || bot.video_provider.is_some())
        && bot.access != Access::Research
        && program_name(&bot.agent) != "droid"
}

struct GenerationGrant(String);

impl GenerationGrant {
    fn register(root: &Path, bot: &BoxBot, run_id: &str, limit: Duration) -> Option<Self> {
        let directory = home(root, &bot.id).canonicalize().ok()?;
        if !directory.starts_with(root.canonicalize().ok()?) {
            return None;
        }
        generation_grants().lock().ok()?.insert(run_id.to_owned(), GenerationAccess {
            bot_id: bot.id.clone(), directory, voice_only: bot.voice_only,
            voice_enabled: bot.voice_over,
            voice_provider: bot.voice_over_provider.clone(),
            speech_settings: bot.speech_settings.clone(),
            image_provider: bot.image_provider.clone(),
            video_provider: bot.video_provider.clone(),
            ends_at: std::time::Instant::now() + limit,
        });
        Some(Self(run_id.to_owned()))
    }
}

impl Drop for GenerationGrant {
    fn drop(&mut self) {
        if let Ok(mut grants) = generation_grants().lock() {
            grants.remove(&self.0);
        }
    }
}

pub(crate) fn generation_access(bot_id: &str, run_id: &str) -> Option<GenerationAccess> {
    generation_grants().lock().ok()?.get(run_id)
        .filter(|grant| grant.bot_id == bot_id)
        .cloned()
}

/// Tag `spacron-mcp`'s URL with this bot run's identity and browser mode so
/// the MCP server can gate `browser_*` tools per bot and route local browser
/// calls to an isolated hidden offscreen window (or visible Browser panel tab).
fn with_bot_mcp_query(url: &str, bot: &BoxBot, run_id: &str) -> String {
    let browser_mode = if !bot.browser {
        "off"
    } else if bot.browser_visible {
        "visible"
    } else {
        "hidden"
    };
    let sep = if url.contains('?') { '&' } else { '?' };
    let encoded_name = percent_encoding::utf8_percent_encode(
        bot.name.trim(),
        percent_encoding::NON_ALPHANUMERIC,
    );
    format!(
        "{url}{sep}botId={}&botRunId={}&botBrowser={browser_mode}&botName={encoded_name}",
        bot.id, run_id
    )
}

/// Whether this `opencode run` knows `--standalone`.
async fn has_standalone(exe: &str, cwd: &Path, out: &Path) -> bool {
    let argv = [exe.to_string(), "run".into(), "--help".into()];
    let ran = spawn_headless(&argv, cwd, out, &[], std::time::Duration::from_secs(30), None).await;
    let found = ran.is_ok() && std::fs::read_to_string(out).is_ok_and(|t| t.contains("--standalone"));
    let _ = std::fs::remove_file(out);
    found
}

/// The MCP servers this bot gets for one run: the synced set narrowed to the
/// bot's own picks, with a box's shared sign-ins resolved to its proxy.
/// Written owner-only for the run and removed after.
fn run_mcp_config(root: &Path, bot: &BoxBot, run_id: &str, limit: Duration) -> Option<(PathBuf, Vec<String>)> {
    if !bot.connectors {
        return None;
    }
    let text = std::fs::read_to_string(dir(root).join("mcp.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let servers = value.get("mcpServers")?.as_object()?;
    let mut picked: serde_json::Map<String, Value> = servers.iter()
        .filter(|(key, _)| bot.mcp_keys.as_ref().is_none_or(|keys| keys.iter().any(|k| k == *key)))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if picked.is_empty() {
        return None;
    }
    if let Some(own) = picked.get_mut(SPACRON_TOOLS_KEY).and_then(Value::as_object_mut) {
        if let Some(url) = own.get("url").and_then(Value::as_str).map(str::to_owned) {
            own.insert("url".into(), Value::String(with_bot_mcp_query(&url, bot, run_id)));
            // Every CLI stops a tool call after a limit of its own, from 5
            // seconds to hours. A video cut off there is paid for and lost, so
            // a call may last as long as the run. Milliseconds under Claude
            // Code's name; `bot_mcp` and `codex_mcp_flags` translate it.
            own.insert("timeout".into(), json!(limit.as_millis() as u64));
        }
    }
    let keys: Vec<String> = picked.keys().cloned().collect();
    let body = super::box_proxy::resolve(&json!({ "mcpServers": picked }).to_string());
    let path = dir(root).join("run-mcp").join(format!("{run_id}.json"));
    std::fs::create_dir_all(path.parent()?).ok()?;
    std::fs::write(&path, body).ok()?;
    restrict(&path);
    Some((path, keys))
}

// ── Bot Builder ─────────────────────────────────────────────────────────────

fn proposals_dir(root: &Path) -> PathBuf {
    dir(root).join("proposals")
}

/// Bare `.md` filename allowed beside a Bot Builder proposal in `new-bots/`.
fn valid_proposal_md_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return false;
    }
    let path = Path::new(trimmed);
    let mut comps = path.components();
    matches!(comps.next(), Some(std::path::Component::Normal(_)))
        && comps.next().is_none()
        && path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("md"))
}

/// Read an optional companion Markdown soul file in `new-bots/` for a proposal.
fn read_proposal_soul_file(source: &Path, json_path: &Path, spec: &serde_json::Map<String, Value>) -> Option<(PathBuf, String)> {
    let explicit = spec.get("soulFile").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
    let mut candidates = Vec::new();
    if let Some(name) = explicit {
        if valid_proposal_md_name(name) {
            candidates.push(source.join(name));
        }
    } else if let Some(stem) = json_path.file_stem().and_then(|s| s.to_str()).filter(|s| !s.is_empty()) {
        for suffix in [format!("{stem}.soul.md"), format!("{stem}.md")] {
            if valid_proposal_md_name(&suffix) {
                candidates.push(source.join(suffix));
            }
        }
    }
    for candidate in candidates {
        let ok = std::fs::metadata(&candidate).map(|m| m.is_file() && m.len() <= MAX_PROPOSAL_BYTES).unwrap_or(false);
        if !ok {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(&candidate) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return Some((candidate, trimmed.to_string()));
            }
        }
    }
    None
}

/// After a run of a bot that may create bots: move the specs it wrote to
/// `new-bots/` into the proposal queue, where the desktop picks them up,
/// checks them and adds the bots (`proposals`, `proposals_ack`).
fn collect_proposals(root: &Path, bot: &BoxBot) {
    let source = home(root, &bot.id).join("new-bots");
    let Ok(entries) = std::fs::read_dir(&source) else { return };
    let queue = proposals_dir(root);
    if std::fs::create_dir_all(&queue).is_err() {
        return;
    }
    let mut taken = 0;
    let mut consumed_md: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let small = entry.metadata().map(|m| m.is_file() && m.len() <= MAX_PROPOSAL_BYTES).unwrap_or(false);
        let spec = small.then(|| std::fs::read_to_string(&path).ok()).flatten()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .filter(|v| v.is_object());
        let _ = std::fs::remove_file(&path);
        let Some(mut spec) = spec else { continue };
        if let Some(obj) = spec.as_object_mut() {
            let has_explicit = obj.get("soulFile").and_then(|v| v.as_str()).is_some_and(|s| !s.trim().is_empty());
            let has_inline = obj.get("soul").and_then(|v| v.as_str()).is_some_and(|s| !s.trim().is_empty());
            if has_explicit || !has_inline {
                if let Some((md_path, soul_text)) = read_proposal_soul_file(&source, &path, obj) {
                    obj.insert("soul".into(), Value::String(soul_text));
                    consumed_md.push(md_path);
                }
            }
            obj.remove("soulFile");
        }
        if taken >= MAX_PROPOSALS {
            continue;
        }
        taken += 1;
        let id = uuid::Uuid::new_v4().to_string();
        let proposal = json!({
            "id": id, "createdBy": bot.id, "createdByName": bot.name, "creatorAccess": bot.access,
            "createdAt": now_ms(), "spec": spec,
        });
        let _ = write_json(&queue.join(format!("{id}.json")), &proposal);
    }
    for md_path in consumed_md {
        let _ = std::fs::remove_file(md_path);
    }
}

/// A bot asks for a group chat, optionally with new bots in it. Bots live in
/// the desktop's own list, so the request goes in the same queue as bot
/// proposals; the desktop adds the new bots, then makes the group.
pub(crate) fn propose_group(root: &Path, creator_id: &str, name: &str, members: &[String], new_bots: Vec<Value>) -> Result<String, String> {
    let name: String = name.trim().chars().take(80).collect();
    if name.is_empty() { return Err("Give the group a name.".into()); }
    if new_bots.len() > MAX_PROPOSALS { return Err(format!("Create at most {MAX_PROPOSALS} new bots at once.")); }
    let config: BotsConfig = read_json(&dir(root).join("bots.json"));
    let creator = config.bots.iter().find(|b| b.id == creator_id).ok_or("Only a bot can ask for a group.")?;
    let mut specs = Vec::new();
    for spec in new_bots {
        let obj = spec.as_object().ok_or("Each new bot needs a name and instructions.")?;
        let has = |k: &str| obj.get(k).and_then(|v| v.as_str()).is_some_and(|s| !s.trim().is_empty());
        if !has("name") || !has("instructions") { return Err("Each new bot needs a name and instructions.".into()); }
        if spec.to_string().len() as u64 > MAX_PROPOSAL_BYTES { return Err("A new bot's description is too long.".into()); }
        specs.push(spec);
    }
    let members: Vec<String> = members.iter().map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).collect();
    if members.len() + specs.len() < 2 { return Err("A group needs at least two bots.".into()); }
    for m in &members {
        if find_peer(&config, m).is_none() {
            return Err(format!("No bot called \"{m}\". Use list_bots, or describe it under new_bots."));
        }
    }
    let queue = proposals_dir(root);
    std::fs::create_dir_all(&queue).map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let proposal = json!({
        "id": id, "createdBy": creator.id, "createdByName": creator.name, "creatorAccess": creator.access,
        "createdAt": now_ms(), "spec": {},
        "group": { "name": name, "members": members, "newBots": specs },
    });
    write_json(&queue.join(format!("{id}.json")), &proposal)?;
    Ok(format!("Asked Spacron to create the group \"{name}\"{}. It appears in the Bots panel in a moment; new bots start switched off until the user reviews them.",
        if specs.is_empty() { String::new() } else { format!(" with {} new bot(s)", specs.len()) }))
}

/// Bots waiting to be added by the desktop.
fn proposals(root: &Path) -> Vec<Value> {
    let mut out: Vec<Value> = std::fs::read_dir(proposals_dir(root)).into_iter().flatten().flatten()
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|t| serde_json::from_str(&t).ok())
        .collect();
    out.sort_by_key(|p: &Value| p["createdAt"].as_u64().unwrap_or(0));
    out
}

/// The desktop added (or rejected) these proposals: drop them from the queue.
pub(crate) fn proposals_ack(args: Value, root: &Path) -> Result<Value, String> {
    let ids: Vec<String> = serde_json::from_value(args.get("ids").cloned().unwrap_or(json!([]))).map_err(|e| e.to_string())?;
    for id in ids.iter().filter(|id| valid_id(id)) {
        let _ = std::fs::remove_file(proposals_dir(root).join(format!("{id}.json")));
    }
    Ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bot(id: &str, occurrences: Vec<u64>) -> Value {
        json!({ "id": id, "name": "Digest", "instructions": "Summarise the news.", "agent": "claude", "enabled": true, "occurrences": occurrences })
    }

    fn parsed(v: Value) -> BoxBot { serde_json::from_value(v).unwrap() }

    #[test]
    fn agents_that_load_the_runs_own_tools_may_generate_media() {
        let mut b = parsed(bot("a", vec![]));
        b.access = Access::Folder;
        assert!(!may_generate(&b), "nothing is switched on");
        b.voice_over = true;
        for (agent, allowed) in [("claude", true), ("codex", true), ("agy", true), ("droid", false)] {
            b.agent = agent.into();
            assert_eq!(may_generate(&b), allowed, "{agent}");
        }
        b.agent = "agy".into();
        b.access = Access::Research;
        assert!(!may_generate(&b), "a research bot cannot write the audio file");
    }

    #[test]
    fn voice_over_grants_are_scoped_to_the_bot_and_live_run() {
        let root = tempfile::tempdir().unwrap();
        let bot = parsed(bot("voice-test", vec![]));
        assert!(!bot.voice_over);
        let run = uuid::Uuid::new_v4().to_string();
        let directory = home(root.path(), &bot.id);
        std::fs::create_dir_all(&directory).unwrap();
        assert!(generation_access(&bot.id, &run).is_none());
        let grant = GenerationGrant::register(root.path(), &bot, &run, Duration::from_secs(60)).unwrap();
        assert_eq!(generation_access(&bot.id, &run).unwrap().directory, directory.canonicalize().unwrap());
        assert!(generation_access("different-bot", &run).is_none());
        assert!(generation_access(&bot.id, "different-run").is_none());
        drop(grant);
        assert!(generation_access(&bot.id, &run).is_none());
    }

    #[test]
    fn only_full_access_bots_talk_and_peers_skip_the_caller() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir(root.path())).unwrap();
        let mut a = bot("a", vec![]);
        a["access"] = json!("full");
        let mut b = bot("b", vec![]);
        b["name"] = json!("Writer");
        write_json(&dir(root.path()).join("bots.json"), &json!({ "bots": [a, b] })).unwrap();
        assert!(may_talk_to_bots(root.path(), "a"));
        assert!(!may_talk_to_bots(root.path(), "b"));
        let peers_for_a = peers(root.path(), Some("a"));
        assert_eq!(peers_for_a.len(), 1);
        assert_eq!(peers_for_a[0]["id"], "b");
        let all_peers = peers(root.path(), None);
        assert_eq!(all_peers.len(), 2);
        let chat = read_bot_chat(root.path(), "Writer", 5).unwrap();
        assert_eq!(chat["id"], "b");
        let config: BotsConfig = read_json(&dir(root.path()).join("bots.json"));
        assert_eq!(find_peer(&config, " writer ").map(|p| p.id.as_str()), Some("b"));
        let err = tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap()
            .block_on(ask_bot(root.path(), Some("a"), "a", "hi", true)).unwrap_err();
        assert!(err.contains("itself"));
    }

    #[test]
    fn a_group_request_is_queued_for_the_app_to_adopt() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir(root.path())).unwrap();
        let mut a = bot("a", vec![]);
        a["access"] = json!("full");
        write_json(&dir(root.path()).join("bots.json"), &json!({ "bots": [a] })).unwrap();
        let new = vec![json!({ "name": "Sales", "instructions": "Follow up leads." })];
        assert!(propose_group(root.path(), "a", "Flow", &[], vec![]).is_err());
        assert!(propose_group(root.path(), "a", "Flow", &["ghost".into()], new.clone()).is_err());
        assert!(propose_group(root.path(), "a", "Flow", &["a".into()], new).is_ok());
        let queued = proposals(root.path());
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0]["group"]["name"], "Flow");
    }

    #[test]
    fn a_project_folder_reaches_each_agent_and_the_prompt() {
        let project = tempfile::tempdir().unwrap();
        let dir = project.path().to_string_lossy().to_string();
        let mut b = parsed(bot("a", vec![]));
        b.project_dir = Some(dir.clone());
        b.access = Access::Folder;

        // Claude: --add-dir, followed by another option so it never swallows the prompt.
        let claude = bot_command(&b, "Write the report.", None).unwrap();
        let at = claude.iter().position(|a| a == "--add-dir").unwrap();
        assert_eq!(claude[at + 1], dir);
        assert!(claude[at + 2].starts_with("--"), "{claude:?}");
        assert_eq!(claude.last().unwrap(), "Write the report.");

        b.agent = "codex".into();
        let codex = bot_command(&b, "p", None).unwrap();
        assert!(codex.windows(2).any(|w| w[0] == "--add-dir" && w[1] == dir), "{codex:?}");
        assert_eq!(codex.last().unwrap(), "p");

        b.agent = "agy".into();
        let agy = bot_command(&b, "p", None).unwrap();
        let n = agy.len();
        assert_eq!((agy[n - 2].as_str(), agy[n - 1].as_str()), ("--print", "p"), "--print keeps its prompt: {agy:?}");
        assert!(agy.windows(2).any(|w| w[0] == "--add-dir" && w[1] == dir));

        let prompt = bot_prompt(&b);
        assert!(prompt.contains(&dir) && prompt.contains("never delete, move or reorganise"));
        b.access = Access::Research;
        assert!(bot_prompt(&b).contains("You may read it, but not change it."));

        // A folder that no longer exists is left out entirely.
        b.project_dir = Some(project.path().join("gone").to_string_lossy().to_string());
        b.access = Access::Folder;
        b.agent = "claude".into();
        assert!(!bot_command(&b, "p", None).unwrap().contains(&"--add-dir".to_string()));
        assert!(!bot_prompt(&b).contains("project folder"));
    }

    #[test]
    fn ids_that_could_escape_the_home_folder_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        for id in ["../x", "a/b", "", "a b", "..", "a\\b"] {
            assert!(sync(json!({ "bots": [bot(id, vec![])] }), dir.path()).is_err(), "{id:?}");
        }
        assert!(sync(json!({ "bots": [bot("ok-1_A", vec![])] }), dir.path()).is_ok());
    }

    #[test]
    fn sync_needs_a_headless_agent_and_instructions() {
        let dir = tempfile::tempdir().unwrap();
        let aider = json!({ "bots": [{ "id": "a", "name": "x", "instructions": "p", "agent": "aider", "enabled": true }] });
        assert!(sync(aider, dir.path()).is_err());
        let empty = json!({ "bots": [{ "id": "a", "name": "x", "instructions": "  ", "agent": "claude", "enabled": true }] });
        assert!(sync(empty, dir.path()).is_err());
    }

    #[test]
    fn sync_replaces_the_whole_list_and_keeps_settings() {
        let dir = tempfile::tempdir().unwrap();
        sync(json!({ "bots": [bot("a", vec![1]), bot("b", vec![])] }), dir.path()).unwrap();
        sync(json!({ "bots": [bot("c", vec![])], "enabled": false, "catchUpMinutes": 5, "maxRunMinutes": 20 }), dir.path()).unwrap();
        let saved: BotsConfig = read_json(&super::dir(dir.path()).join("bots.json"));
        assert_eq!(saved.bots.iter().map(|b| b.id.as_str()).collect::<Vec<_>>(), ["c"]);
        assert!(!saved.enabled);
        assert_eq!((saved.catch_up_minutes, saved.max_run_minutes), (5, 20));
        assert_eq!(max_run(&saved), Duration::from_secs(20 * 60));
    }

    #[test]
    fn mcp_config_is_written_apart_private_and_removed_when_empty() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = r#"{"mcpServers":{"spacron-linear":{"type":"http","url":"https://x"}}}"#;
        sync(json!({ "bots": [], "mcpConfig": cfg }), dir.path()).unwrap();
        let path = super::dir(dir.path()).join("mcp.json");
        assert_eq!(mcp_keys(&std::fs::read_to_string(&path).unwrap()), ["spacron-linear"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let saved = std::fs::read_to_string(super::dir(dir.path()).join("bots.json")).unwrap();
        assert!(!saved.contains("spacron-linear"), "the config is not duplicated into bots.json");
        assert!(sync(json!({ "bots": [], "mcpConfig": "{not json" }), dir.path()).is_err());
        sync(json!({ "bots": [] }), dir.path()).unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn additional_bot_agents_launch_with_their_headless_modes() {
        let prompt = "Summarise the news.\nKeep the prompt together.";
        for (agent, expected) in [
            ("agy", vec!["agy", "--model", "example", "--print", prompt]),
            ("pi", vec!["pi", "--print", "--model", "example", prompt]),
            ("cursor-agent", vec!["cursor-agent", "--print", "--model", "example", prompt]),
            ("grok", vec!["grok", "--model", "example", "--single", prompt]),
            ("dsh", vec!["dsh", "headless", prompt]),
            ("kilo", vec!["kilo", "run", "--model", "example", prompt]),
        ] {
            assert_eq!(bot_agent_command(agent, prompt, Some("example")).unwrap(), expected);
        }
        assert!(bot_agent_command("freebuff", prompt, None).is_err());
    }

    #[test]
    fn claude_flags_follow_the_access_level_and_keep_the_prompt_last() {
        let mut b = parsed(bot("a", vec![]));
        let research = bot_command(&b, "Summarise the news.", None).unwrap();
        assert_eq!(&research[..2], ["claude", "-p"]);
        assert!(research.windows(2).any(|w| w == ["--permission-mode", "dontAsk"]));
        assert!(research.contains(&"WebSearch".to_string()) && !research.contains(&"Write".to_string()));
        assert!(research.last().unwrap().ends_with("Summarise the news."));

        b.access = Access::Folder;
        let keys = vec!["spacron-linear".to_string()];
        let folder = bot_command(&b, "Summarise the news.", Some((Path::new("/m.json"), &keys))).unwrap();
        let at = |s: &str| folder.iter().position(|x| x == s).unwrap();
        assert!(folder.windows(2).any(|w| w == ["--mcp-config", "/m.json"]));
        assert!(folder.contains(&"mcp__spacron-linear".to_string()) && folder.contains(&"Write".to_string()));
        // Each list option is closed by the next option, never by the prompt.
        assert!(at("--mcp-config") < at("--allowedTools") && at("--allowedTools") < at("--permission-mode"));
        assert_eq!(at("--permission-mode") + 2, folder.len() - 1);

        b.access = Access::Full;
        let full = bot_command(&b, "Summarise the news.", None).unwrap();
        assert!(full.windows(2).any(|w| w == ["--permission-mode", "bypassPermissions"]));
        assert!(!full.contains(&"--allowedTools".to_string()));
    }

    #[test]
    fn box_tools_never_let_a_limited_bot_launch_programs() {
        let mut b = parsed(bot("a", vec![]));
        b.access = Access::Folder;
        let keys = vec!["spacron-box".to_string()];
        let no_desktop = bot_command(&b, "p", Some((Path::new("/m.json"), &keys))).unwrap();
        assert!(no_desktop.contains(&"mcp__spacron-box__list_agents".to_string()));
        let allow_at = no_desktop.iter().position(|a| a == "--allowedTools").unwrap();
        let deny_at = no_desktop.iter().position(|a| a == "--disallowedTools").unwrap();
        assert!(!no_desktop[allow_at..].iter().any(|a| a.contains("desktop_")), "computer use off: no desktop tool is allowed");
        assert!(no_desktop[deny_at..allow_at].iter().any(|a| a == "mcp__spacron-box__desktop_click"), "and they are denied outright");
        b.computer_use = true;
        let argv = bot_command(&b, "p", Some((Path::new("/m.json"), &keys))).unwrap();
        assert!(argv.contains(&"mcp__spacron-box__desktop_click".to_string()));
        assert!(argv.contains(&"mcp__spacron-box__list_agents".to_string()));
        assert!(!argv.iter().any(|a| a == "mcp__spacron-box" || a.ends_with("desktop_launch")));
        assert!(!argv.iter().any(|a| a.ends_with("__spawn_agent") || a.ends_with("__delegate_task")), "limited bots cannot start agents");
        assert!(argv.contains(&"mcp__spacron-box__report_status".to_string()));
        b.access = Access::Full;
        assert!(bot_command(&b, "p", Some((Path::new("/m.json"), &keys))).unwrap().iter().all(|a| !a.starts_with("mcp__")), "full access needs no allow list");
        // Full access still keeps the desktop off unless computer use is on.
        b.computer_use = false;
        let full = bot_command(&b, "p", Some((Path::new("/m.json"), &keys))).unwrap();
        assert!(full.contains(&"--disallowedTools".to_string()) && full.iter().any(|a| a == "mcp__spacron-box__desktop_click"));
        // On this PC, Spacron's own desktop and browser tools follow their switches.
        let pc = vec!["spacron-mcp".to_string()];
        b.access = Access::Folder;
        let off = bot_command(&b, "p", Some((Path::new("/m.json"), &pc))).unwrap();
        assert!(off.iter().any(|a| a == "mcp__spacron-mcp__desktop_click") && off.contains(&"mcp__spacron-mcp".to_string()));
        assert!(off.iter().any(|a| a == "mcp__spacron-mcp__browser_navigate"));
        b.computer_use = true;
        let computer_only = bot_command(&b, "p", Some((Path::new("/m.json"), &pc))).unwrap();
        assert!(!computer_only.iter().any(|a| a == "mcp__spacron-mcp__desktop_click"));
        assert!(computer_only.iter().any(|a| a == "mcp__spacron-mcp__browser_navigate"));
        b.browser = true;
        assert!(!bot_command(&b, "p", Some((Path::new("/m.json"), &pc))).unwrap().contains(&"--disallowedTools".to_string()));
    }

    #[test]
    fn antigravity_bots_pre_approve_what_their_access_allows() {
        let mut b = parsed(bot("a", vec![]));
        b.agent = "agy".into();
        let keys = vec!["spacron-linear".to_string(), "spacron-mcp".to_string(), "spacron-box".to_string()];
        let run = |b: &BoxBot| bot_command(b, "p", Some((Path::new("/m.json"), &keys))).unwrap();
        let rules = |argv: &[String], list: &str| -> Vec<String> {
            let at = argv.iter().position(|a| a == "--settings").unwrap();
            let settings: Value = serde_json::from_str(&argv[at + 1]).unwrap();
            settings["permissions"][list].as_array().into_iter().flatten()
                .filter_map(|v| v.as_str().map(str::to_owned)).collect()
        };

        let research = run(&b);
        let allow = rules(&research, "allow");
        assert!(allow.contains(&"mcp(spacron-linear/*)".to_string()) && allow.contains(&"mcp(spacron-box/list_agents)".to_string()));
        assert!(!allow.iter().any(|r| r == "mcp(spacron-box/*)" || r.ends_with("/spawn_agent)")), "limited bots cannot start agents");
        assert!(rules(&research, "deny").contains(&"mcp(spacron-bot/desktop_click)".to_string()));
        assert!(rules(&research, "deny").contains(&"mcp(spacron-bot/browser_navigate)".to_string()));
        assert!(allow.contains(&"mcp(spacron-bot/*)".to_string()) && !allow.iter().any(|r| r.starts_with("mcp(spacron-mcp/")));
        assert!(!research.iter().any(|a| a == "--mode" || a == "--dangerously-skip-permissions"));
        assert_eq!(research[research.len() - 2..], ["--print".to_string(), "p".to_string()]);

        b.access = Access::Folder;
        assert!(run(&b).windows(2).any(|w| w == ["--mode", "accept-edits"]));

        b.access = Access::Full;
        b.computer_use = true;
        b.browser = true;
        let full = run(&b);
        assert!(full.contains(&"--dangerously-skip-permissions".to_string()));
        assert_eq!(rules(&full, "deny"), ["mcp(spacron-mcp/*)"], "the untagged global server would drive the user's own browser");
        let none = bot_command(&b, "p", None).unwrap();
        assert_eq!(rules(&none, "deny"), ["mcp(spacron-mcp/*)"], "also when the bot has no connectors");
    }

    #[test]
    fn every_agent_with_permission_flags_follows_the_access_level() {
        let mut b = parsed(bot("a", vec![]));
        let keys = vec!["spacron-mcp".to_string()];
        let run = |b: &BoxBot, agent: &str| {
            let mut b = b.clone();
            b.agent = agent.into();
            bot_command(&b, "p", Some((Path::new("/m.json"), &keys))).unwrap()
        };
        let pair = |argv: &[String], flag: &str, value: &str| argv.windows(2).any(|w| w[0] == flag && w[1] == value);
        let permission = |b: &BoxBot| {
            let (var, text) = bot_env(b, "kilo", &keys).unwrap();
            assert_eq!(var, "KILO_CONFIG_CONTENT");
            serde_json::from_str::<Value>(&text).unwrap()["agent"][BOT_AGENT]["permission"].clone()
        };

        // Research.
        let grok = run(&b, "grok");
        assert!(pair(&grok, "--permission-mode", "dontAsk") && pair(&grok, "--allow", "MCPTool(spacron-mcp__*)"));
        assert!(!pair(&grok, "--allow", "Edit") && pair(&grok, "--deny", "MCPTool(spacron-mcp__desktop_click)"));
        assert_eq!(grok[grok.len() - 2..], ["--single".to_string(), "p".to_string()], "--single keeps its prompt");
        assert!(pair(&run(&b, "pi"), "--exclude-tools", "bash,powershell,edit,write"));
        assert!(pair(&run(&b, "dsh"), "--permission-mode", "read-only"));
        for agent in ["opencode", "kilo"] {
            let argv = run(&b, agent);
            assert!(pair(&argv, "--agent", BOT_AGENT) && !argv.contains(&"--auto".to_string()), "{argv:?}");
            assert_eq!(argv.last().unwrap(), "p");
        }
        let limits = permission(&b);
        assert_eq!((limits["*"].as_str(), limits["spacron-mcp_*"].as_str()), (Some("deny"), Some("allow")));
        assert_eq!(limits["spacron-mcp_desktop_click"], "deny");
        assert!(limits.get("edit").is_none() && limits.get("bash").is_none());
        let cursor = run(&b, "cursor-agent");
        assert!(!cursor.contains(&"--force".to_string()) && cursor.contains(&"--approve-mcps".to_string()));

        // Work in its folder.
        b.access = Access::Folder;
        assert!(pair(&run(&b, "grok"), "--allow", "Edit"));
        assert!(pair(&run(&b, "pi"), "--exclude-tools", "bash,powershell"));
        assert!(pair(&run(&b, "dsh"), "--permission-mode", "workspace-write"));
        assert_eq!(permission(&b)["edit"], "allow");

        // Full access, with computer use and browser.
        b.access = Access::Full;
        b.computer_use = true;
        b.browser = true;
        assert!(pair(&run(&b, "grok"), "--permission-mode", "bypassPermissions"));
        assert!(!run(&b, "pi").contains(&"--tools".to_string()));
        assert!(pair(&run(&b, "dsh"), "--permission-mode", "danger-full-access"));
        let open = run(&b, "opencode");
        assert!(open.contains(&"--auto".to_string()) && !open.contains(&"--agent".to_string()));
        assert!(bot_env(&b, "opencode", &keys).is_none());
        assert!(run(&b, "cursor-agent").contains(&"--force".to_string()));
    }

    #[test]
    fn other_agents_get_their_own_flags_in_the_right_place() {
        let mut b = parsed(bot("a", vec![]));
        b.agent = "codex".into();
        b.access = Access::Folder;
        let codex = bot_command(&b, "Summarise the news.", None).unwrap();
        assert_eq!(&codex[..4], ["codex", "exec", "--sandbox", "workspace-write"]);
        assert!(codex.contains(&"--skip-git-repo-check".to_string()), "a bot's home is not a git repo");
        assert_eq!(codex.last().unwrap(), "Summarise the news.", "the prompt stays last");
        let network = "sandbox_workspace_write.network_access=true".to_string();
        assert!(codex.windows(2).any(|w| w[0] == "-c" && w[1] == network), "{codex:?}");
        let never = "approval_policy=\"never\"".to_string();
        assert!(codex.contains(&never), "nobody can approve anything in an unattended run");
        for access in [Access::Research, Access::Full] {
            b.access = access;
            let codex = bot_command(&b, "p", None).unwrap();
            assert!(!codex.contains(&network));
            assert_eq!(codex.contains(&never), access == Access::Research);
        }
        b.agent = "gemini".into();
        b.access = Access::Full;
        let gemini = bot_command(&b, "Summarise the news.", None).unwrap();
        let n = gemini.len();
        assert_eq!(gemini[n - 3], "--yolo");
        assert_eq!(gemini[n - 2], "-p", "-p still sits right before its prompt");
    }

    #[test]
    fn codex_gets_a_windows_sandbox_unless_one_is_already_chosen() {
        let home = tempfile::tempdir().unwrap();
        let config = home.path().join("config.toml");
        let mut b = parsed(bot("a", vec![]));
        b.agent = "codex".into();
        let on = ["-c", "windows.sandbox=\"unelevated\""];
        for access in [Access::Research, Access::Folder] {
            b.access = access;
            assert_eq!(codex_windows_sandbox_flags(&b, None), on);
            assert_eq!(codex_windows_sandbox_flags(&b, Some(home.path())), on, "no config file yet");
        }
        std::fs::write(&config, "model = \"x\"\n[windows]\nother = 1\n").unwrap();
        assert_eq!(codex_windows_sandbox_flags(&b, Some(home.path())), on);
        std::fs::write(&config, "[windows]\n# sandbox = \"elevated\"\n[other]\nsandbox = \"x\"\n").unwrap();
        assert_eq!(codex_windows_sandbox_flags(&b, Some(home.path())), on, "a comment or another table is no choice");
        for text in ["[windows]\nsandbox = \"elevated\"\n", "windows.sandbox = \"elevated\"\n", "windows = { sandbox = \"elevated\" }\n"] {
            std::fs::write(&config, text).unwrap();
            assert!(codex_windows_sandbox_flags(&b, Some(home.path())).is_empty(), "a stricter choice is kept: {text}");
        }
        b.access = Access::Full;
        assert!(codex_windows_sandbox_flags(&b, None).is_empty());
    }

    #[tokio::test]
    async fn codex_waits_for_spacrons_server_only_while_it_answers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.json");
        // Reserve the port throughout the test so no parallel test can claim it.
        let socket = tokio::net::TcpSocket::new_v4().unwrap();
        socket.set_reuseaddr(false).unwrap();
        socket.bind(([127, 0, 0, 1], 0).into()).unwrap();
        let port = socket.local_addr().unwrap().port();
        std::fs::write(&path, json!({ "mcpServers": {
            "spacron-mcp": { "type": "sse", "url": format!("http://127.0.0.1:{port}/sse?token=t") },
            "other": { "type": "http", "url": format!("http://127.0.0.1:{port}/mcp") },
        } }).to_string()).unwrap();
        let mut b = parsed(bot("a", vec![]));
        b.agent = "codex".into();
        let required = "mcp_servers.spacron-mcp.required=true".to_string();
        assert!(!codex_mcp_flags(&b, &path).contains(&required), "a server that is down must not stop a run");
        let _listener = socket.listen(1).unwrap();
        let flags = codex_mcp_flags(&b, &path);
        assert!(flags.contains(&required));
        assert!(!flags.iter().any(|f| f.starts_with("mcp_servers.other.required")), "someone else's server must not stop a run");
    }

    #[test]
    fn codex_bots_get_their_connectors_as_overrides() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.json");
        std::fs::write(&path, json!({ "mcpServers": {
            "spacron-mcp": { "type": "sse", "url": "http://127.0.0.1:9/sse?token=t", "timeout": 7_200_000 },
            "gmail": { "type": "http", "url": "https://x/mcp" },
            "keyed": { "type": "http", "url": "https://y/mcp", "headers": { "Authorization": "k" } },
            "files": { "command": "npx", "args": ["-y", "pkg"], "env": { "A": "b" } },
        } }).to_string()).unwrap();
        let mut b = parsed(bot("a", vec![]));
        b.agent = "codex".into();
        let flags = codex_mcp_flags(&b, &path);
        assert!(flags.contains(&"mcp_servers.spacron-mcp.url=\"http://127.0.0.1:9/mcp?token=t\"".to_string()));
        assert!(flags.contains(&"mcp_servers.spacron-mcp.default_tools_approval_mode=\"approve\"".to_string()));
        assert!(flags.contains(&"mcp_servers.spacron-mcp.tool_timeout_sec=7200".to_string()));
        assert!(flags.contains(&"mcp_servers.gmail.url=\"https://x/mcp\"".to_string()));
        assert!(flags.contains(&"mcp_servers.gmail.default_tools_approval_mode=\"approve\"".to_string()));
        assert!(flags.contains(&"mcp_servers.files.args=[\"-y\", \"pkg\"]".to_string()));
        assert!(flags.contains(&"mcp_servers.files.env={ \"A\" = \"b\" }".to_string()));
        assert!(flags.iter().all(|f| !f.contains("keyed")), "headers cannot reach Codex");
        let disabled = flags.iter().find(|f| f.starts_with("mcp_servers.spacron-mcp.disabled_tools=")).unwrap();
        assert!(disabled.contains("\"desktop_click\"") && disabled.contains("\"browser_navigate\""));

        b.browser = true;
        let browser_flags = codex_mcp_flags(&b, &path);
        let browser_disabled = browser_flags.iter().find(|f| f.starts_with("mcp_servers.spacron-mcp.disabled_tools=")).unwrap();
        assert!(browser_disabled.contains("\"desktop_click\"") && !browser_disabled.contains("\"browser_navigate\""));

        let argv = bot_command(&b, "p", Some((&path, &["gmail".to_string()]))).unwrap();
        assert_eq!(argv.last().unwrap(), "p", "the prompt stays last");
        assert!(argv.contains(&"-c".to_string()));
    }

    #[test]
    fn the_prompt_names_the_bot_and_says_what_it_may_do() {
        let mut b = parsed(bot("a", vec![]));
        assert!(bot_prompt(&b).contains("cannot create or change files"));
        assert!(bot_prompt(&b).contains("Do not use dashes as punctuation"), "replies are asked to leave dashes out");
        assert!(!bot_prompt(&b).contains("browser_navigate"));
        b.access = Access::Folder;
        let p = bot_prompt(&b);
        assert!(p.contains("\"Digest\"") && p.contains("save results there"));
        assert!(p.contains("choose a video fallback provider"));
        assert!(p.contains("call the connected Higgsfield MCP tool directly"));
        assert!(p.contains("takes precedence over built-in generation and the Spacron fallback"));
        assert!(p.ends_with("Your job:\nSummarise the news."));
        b.browser = true;
        let hidden = bot_prompt(&b);
        assert!(hidden.contains("browser_navigate"));
        assert!(!hidden.contains("Show the browser while it works"));
        b.browser_visible = true;
        let vis = bot_prompt(&b);
        assert!(vis.contains("browser_navigate") && vis.contains("Show the browser while it works"));
        for prompt in [&hidden, &vis] {
            assert!(prompt.contains("browser_navigate_back"));
            assert!(prompt.contains("browser_tabs action=close and its index"));
            assert!(prompt.contains("Close only tabs you opened for this job"));
            assert!(prompt.contains("Get a fresh snapshot after recovery"));
        }
        assert!(vis.ends_with("Your job:\nSummarise the news."));
    }

    #[test]
    fn a_missed_occurrence_is_recorded_once_and_not_run() {
        let dir = tempfile::tempdir().unwrap();
        let old = now_ms() - 2 * 60 * 60_000;
        sync(json!({ "bots": [bot("a", vec![old])], "enabled": true, "catchUpMinutes": 15 }), dir.path()).unwrap();
        tick(dir.path());
        tick(dir.path());
        let runs: Vec<BotRun> = read_json(&super::dir(dir.path()).join("runs.json"));
        assert_eq!(runs.len(), 1);
        assert_eq!((runs[0].status.as_str(), runs[0].trigger.as_str()), ("missed", "schedule"));
    }

    #[test]
    fn a_paused_schedule_or_master_switch_fires_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let old = now_ms() - 2 * 60 * 60_000;
        let mut paused = bot("a", vec![old]);
        paused["enabled"] = json!(false);
        sync(json!({ "bots": [paused] }), dir.path()).unwrap();
        tick(dir.path());
        sync(json!({ "bots": [bot("b", vec![old])], "enabled": false }), dir.path()).unwrap();
        tick(dir.path());
        let runs: Vec<BotRun> = read_json(&super::dir(dir.path()).join("runs.json"));
        assert!(runs.is_empty());
    }

    #[test]
    fn codex_json_runs_show_the_answer_or_the_real_error() {
        let ok = concat!(
            "Reading additional input from stdin...\n",
            "{\"type\":\"thread.started\",\"thread_id\":\"t\"}\n",
            "hook: SessionStart\n",
            "{\"type\":\"item.completed\",\"item\":{\"id\":\"i0\",\"type\":\"reasoning\",\"text\":\"thinking\"}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"id\":\"progress\",\"type\":\"agent_message\",\"text\":\"I’m here.\"}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"id\":\"i1\",\"type\":\"agent_message\",\"text\":\"Hello there.\"}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"id\":\"update\",\"type\":\"agent_message\",\"phase\":\"commentary\",\"text\":\"Finished.\"}}\n",
            "{\"type\":\"turn.completed\"}\n",
        );
        assert_eq!(agent_reply(ok).as_deref(), Some("Hello there."));
        assert_eq!(agent_error(ok), None);
        // The shape a usage limit produced on Codex 0.172 (captured live).
        let failed = concat!(
            "{\"type\":\"thread.started\",\"thread_id\":\"t\"}\n{\"type\":\"turn.started\"}\n",
            "{\"type\":\"error\",\"message\":\"You have hit your usage limit.\"}\n",
            "{\"type\":\"turn.failed\",\"error\":{\"message\":\"You have hit your usage limit.\"}}\n",
        );
        assert_eq!(agent_reply(failed).as_deref(), Some(""));
        assert_eq!(agent_error(failed).as_deref(), Some("You have hit your usage limit."));
        // Plain text (older runs, other agents) is not Codex JSON.
        assert_eq!(agent_reply("OpenAI Codex v0.172.0\nuser\nhi"), None);
    }

    #[test]
    fn opencode_chat_extracts_assistant_text_from_run_events() {
        let events = concat!(
            "startup diagnostic\n",
            r#"{"type":"step_start","sessionID":"ses_1","timestamp":1}"#, "\n",
            r##"{"type":"text","sessionID":"ses_1","timestamp":2,"part":{"type":"text","text":"# First\n\nParagraph"}}"##, "\n",
            r#"{"type":"tool_use","sessionID":"ses_1","timestamp":3,"part":{"type":"tool","text":"Read ."}}"#, "\n",
            r#"{"type":"reasoning","sessionID":"ses_1","timestamp":3,"part":{"type":"reasoning","text":"Private work notes"}}"#, "\n",
            r#"{"type":"text","sessionID":"ses_1","timestamp":4,"part":{"type":"text","text":"Final"}}"#, "\n",
            r#"{"type":"step_finish","sessionID":"ses_1","timestamp":"#,
        );
        assert_eq!(agent_output(events), Some(("# First\n\nParagraph\n\nFinal".into(), 1)));
        assert_eq!(agent_output("Legacy reply"), None);
        assert_eq!(agent_output(r#"{"type":"step_start","sessionID":"ses_1","timestamp":1}"#), Some((String::new(), 0)));
        let mut bot = parsed(bot("a", vec![]));
        bot.agent = "opencode".into();
        assert_eq!(bot_command(&bot, "hello", None).unwrap(), ["opencode", "run", "--format", "json", "--agent", "spacron-bot", "hello"]);
        bot.agent = "kilo".into();
        assert_eq!(bot_command(&bot, "hello", None).unwrap(), ["kilo", "run", "--format", "json", "--agent", "spacron-bot", "hello"]);
    }

    #[test]
    fn logs_are_read_by_run_id_only_and_trimmed_to_the_tail() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path();
        let rel = ".spacron/bots/logs/r1.log";
        std::fs::create_dir_all(ws.join(".spacron/bots/logs")).unwrap();
        let mut body = "x".repeat(MAX_LOG_BYTES);
        body.push_str("END");
        std::fs::write(ws.join(rel), &body).unwrap();
        update_runs(ws, |runs| runs.push(BotRun {
            id: "r1".into(), bot_id: "a".into(), name: "n".into(), started_at: 1, finished_at: Some(2),
            status: "completed".into(), trigger: "manual".into(), detail: None, log: Some(rel.into()), message: None, attachments: Vec::new(),
        }));
        let out = log(json!({ "runId": "r1" }), ws).unwrap();
        assert_eq!(out["truncated"], json!(true));
        assert!(out["text"].as_str().unwrap().ends_with("END"));
        assert!(log(json!({ "runId": "../../etc/passwd" }), ws).is_err());
    }

    #[test]
    fn stopping_a_run_this_process_does_not_own_marks_it_interrupted() {
        let dir = tempfile::tempdir().unwrap();
        update_runs(dir.path(), |runs| runs.push(BotRun {
            id: "ghost".into(), bot_id: "a".into(), name: "n".into(), started_at: 1, finished_at: None,
            status: "running".into(), trigger: "manual".into(), detail: None, log: None, message: None, attachments: Vec::new(),
        }));
        stop(json!({ "runId": "ghost" }), dir.path()).unwrap();
        let runs: Vec<BotRun> = read_json(&super::dir(dir.path()).join("runs.json"));
        assert_eq!(runs[0].status, "interrupted");
    }

    /// A real agent process, stopped mid-run: it must end quickly as
    /// "stopped", and its own child (the `sleep`) must die with it.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn stop_ends_a_real_run_and_its_children() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let agent = bin.join("claude");
        let marker = dir.path().join("child.pid");
        std::fs::write(&agent, format!("#!/bin/sh\nsleep 30 &\necho $! > {}\nwait\n", marker.display())).unwrap();
        std::fs::set_permissions(&agent, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut b = bot("slow", vec![]);
        b["agent"] = json!(agent.to_string_lossy());
        sync(json!({ "bots": [b] }), dir.path()).unwrap();
        let run_id = run_now(json!({ "id": "slow" }), dir.path()).unwrap()["runId"].as_str().unwrap().to_string();
        for _ in 0..50 { if marker.exists() { break; } tokio::time::sleep(Duration::from_millis(100)).await; }
        let child_pid = std::fs::read_to_string(&marker).unwrap().trim().to_string();
        let started = std::time::Instant::now();
        stop(json!({ "runId": run_id }), dir.path()).unwrap();
        let mut status = String::new();
        for _ in 0..100 {
            let runs: Vec<BotRun> = read_json(&super::dir(dir.path()).join("runs.json"));
            status = runs[0].status.clone();
            if status != "running" { break; }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(status, "stopped");
        assert!(started.elapsed() < Duration::from_secs(8));
        // Gone, or a zombie (dead, waiting for this container's init to reap it).
        #[cfg(target_os = "linux")]
        {
            let mut alive = true;
            for _ in 0..30 {
                let stat = std::fs::read_to_string(format!("/proc/{child_pid}/stat")).unwrap_or_default();
                let state = stat.rsplit(')').next().and_then(|rest| rest.split_whitespace().next()).unwrap_or("");
                alive = !stat.is_empty() && state != "Z" && state != "X";
                if !alive { break; }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            assert!(!alive, "the agent's child ({child_pid}) was left running");
        }
    }

    #[cfg(unix)]
    fn fake_agent(dir: &Path, script: &str) -> String {
        use std::os::unix::fs::PermissionsExt;
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let agent = bin.join("claude");
        std::fs::write(&agent, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&agent, std::fs::Permissions::from_mode(0o755)).unwrap();
        agent.to_string_lossy().to_string()
    }

    #[cfg(unix)]
    async fn wait_run(root: &Path, run_id: &str) -> BotRun {
        for _ in 0..100 {
            let runs: Vec<BotRun> = read_json(&super::dir(root).join("runs.json"));
            if let Some(r) = runs.iter().find(|r| r.id == run_id && r.status != "running") {
                return r.clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("run {run_id} did not finish");
    }

    /// A chat: the second message's run sees the first exchange, and the
    /// message itself is recorded on the run.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn chat_messages_carry_the_conversation() {
        let dir = tempfile::tempdir().unwrap();
        // Answers with the last line of its prompt, and says whether it saw history.
        let agent = fake_agent(dir.path(), r#"for a; do last="$a"; done
case "$last" in *"User: hello"*) echo "SAW-HISTORY";; esac
printf '%s\n' "$last" | tail -n 1"#);
        let mut b = bot("chat", vec![]);
        b["agent"] = json!(agent);
        sync(json!({ "bots": [b] }), dir.path()).unwrap();
        let first = run_now(json!({ "id": "chat", "message": "hello" }), dir.path()).unwrap()["runId"].as_str().unwrap().to_string();
        let r1 = wait_run(dir.path(), &first).await;
        assert_eq!((r1.status.as_str(), r1.trigger.as_str(), r1.message.as_deref()), ("completed", "chat", Some("hello")));
        assert!(log(json!({ "runId": first }), dir.path()).unwrap()["text"].as_str().unwrap().trim().ends_with("hello"));
        let second = run_now(json!({ "id": "chat", "message": "and again" }), dir.path()).unwrap()["runId"].as_str().unwrap().to_string();
        wait_run(dir.path(), &second).await;
        let text = log(json!({ "runId": second }), dir.path()).unwrap()["text"].as_str().unwrap().to_string();
        assert!(text.contains("SAW-HISTORY"), "{text}");
        assert!(run_now(json!({ "id": "chat", "message": "x".repeat(MAX_MESSAGE + 1) }), dir.path()).is_err());

        // Deleting a message removes the record and its log, and the bot stops seeing it.
        let log_rel = read_json::<Vec<BotRun>>(&super::dir(dir.path()).join("runs.json")).into_iter()
            .find(|r| r.id == first).and_then(|r| r.log).unwrap();
        assert!(dir.path().join(&log_rel).exists());
        delete_run(json!({ "runId": first }), dir.path()).unwrap();
        assert!(!dir.path().join(&log_rel).exists(), "the reply's log is gone");
        assert!(read_json::<Vec<BotRun>>(&super::dir(dir.path()).join("runs.json")).iter().all(|r| r.id != first));
        assert!(!conversation(dir.path(), "chat", "", 0).contains("hello"), "later runs no longer see it");
        assert!(delete_run(json!({ "runId": first }), dir.path()).is_err(), "a second delete says there is no such run");
    }

    #[test]
    fn deleting_a_message_removes_it_and_its_reply_everywhere() {
        let root = tempfile::tempdir().unwrap();
        let log_rel = ".spacron/bots/logs/r1.log".to_string();
        std::fs::create_dir_all(root.path().join(".spacron/bots/logs")).unwrap();
        std::fs::write(root.path().join(&log_rel), "Hi Sam, here is your digest.").unwrap();
        let run = BotRun {
            id: "r1".into(), bot_id: "b".into(), name: "Digest".into(), started_at: 1, finished_at: Some(2),
            status: "completed".into(), trigger: "chat".into(), detail: None, log: Some(log_rel.clone()),
            message: Some("hello".into()), attachments: vec![],
        };
        update_runs(root.path(), |runs| runs.insert(0, run));
        assert!(conversation(root.path(), "b", "", 0).contains("User: hello"));

        delete_run(json!({ "runId": "r1" }), root.path()).unwrap();
        assert!(!root.path().join(&log_rel).exists(), "the reply's log is gone");
        assert!(read_json::<Vec<BotRun>>(&dir(root.path()).join("runs.json")).is_empty());
        assert!(!conversation(root.path(), "b", "", 0).contains("hello"), "later runs no longer see it");
        assert!(delete_run(json!({ "runId": "r1" }), root.path()).is_err(), "a second delete says there is no such run");
        assert!(delete_run(json!({}), root.path()).is_err());

        // A whole chat thread goes in one call.
        for (id, message) in [("a", "first"), ("b", "second"), ("keep", "other chat")] {
            let log = format!(".spacron/bots/logs/{id}.log");
            std::fs::write(root.path().join(&log), "answer").unwrap();
            update_runs(root.path(), |runs| runs.insert(0, BotRun {
                id: id.into(), bot_id: "b".into(), name: "Digest".into(), started_at: 1, finished_at: Some(2),
                status: "completed".into(), trigger: "chat".into(), detail: None, log: Some(log),
                message: Some(message.into()), attachments: vec![],
            }));
        }
        delete_run(json!({ "runIds": ["a", "b", "gone-already"] }), root.path()).unwrap();
        let left: Vec<String> = read_json::<Vec<BotRun>>(&dir(root.path()).join("runs.json")).into_iter().map(|r| r.id).collect();
        assert_eq!(left, ["keep"]);
        assert!(!root.path().join(".spacron/bots/logs/a.log").exists() && root.path().join(".spacron/bots/logs/keep.log").exists());
    }

    #[test]
    fn the_run_prompt_layers_job_history_and_message() {
        let mut b = parsed(bot("a", vec![]));
        b.extra_context = Some("Connectors you can use: Gmail".into());
        let p = run_prompt(&b, "User: hi\nYou: hello\n", Some("what's new?"));
        let job = p.find("Your job:").unwrap();
        let extra = p.find("Connectors you can use").unwrap();
        let history = p.find("User: hi").unwrap();
        let message = p.find("what's new?").unwrap();
        assert!(job < extra && extra < history && history < message);
        assert!(!p.contains("new-bots"), "only builder bots are told how to create bots");
        b.can_create_bots = true;
        assert!(run_prompt(&b, "", None).contains("new-bots"));
    }

    /// The Bot Builder: specs it writes become proposals (bad ones are
    /// dropped, at most MAX_PROPOSALS), and acked ones leave the queue.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_builder_bot_proposes_bots_and_the_desktop_acks_them() {
        let dir = tempfile::tempdir().unwrap();
        let agent = fake_agent(dir.path(), r#"i=0; while [ $i -lt 12 ]; do echo "{\"name\":\"Bot $i\",\"instructions\":\"Do $i\"}" > "new-bots/b$i.json"; i=$((i+1)); done
echo 'not json' > new-bots/broken.json; echo '[1,2]' > new-bots/array.json; echo ok"#);
        let mut b = bot("builder", vec![]);
        b["agent"] = json!(agent);
        b["canCreateBots"] = json!(true);
        b["access"] = json!("folder");
        sync(json!({ "bots": [b] }), dir.path()).unwrap();
        let id = run_now(json!({ "id": "builder", "message": "make me bots" }), dir.path()).unwrap()["runId"].as_str().unwrap().to_string();
        assert_eq!(wait_run(dir.path(), &id).await.status, "completed");
        let st = state(dir.path()).unwrap();
        let list = st["proposals"].as_array().unwrap();
        assert_eq!(list.len(), MAX_PROPOSALS);
        assert!(list.iter().all(|p| p["createdBy"] == "builder" && p["creatorAccess"] == "folder" && p["spec"]["name"].is_string()));
        assert_eq!(std::fs::read_dir(home(dir.path(), "builder").join("new-bots")).unwrap().count(), 0, "specs are consumed");
        let ids: Vec<String> = list.iter().take(3).map(|p| p["id"].as_str().unwrap().to_string()).collect();
        proposals_ack(json!({ "ids": ids }), dir.path()).unwrap();
        assert_eq!(state(dir.path()).unwrap()["proposals"].as_array().unwrap().len(), MAX_PROPOSALS - 3);
    }

    #[test]
    fn each_bot_gets_only_its_own_connectors() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = r#"{"mcpServers":{"spacron-gmail":{"type":"http","url":"spacron-box-proxy://spacron-gmail"},"spacron-playwright":{"command":"npx","args":[]},"spacron-linear":{"type":"http","url":"https://l"}}}"#;
        sync(json!({ "bots": [], "mcpConfig": cfg }), dir.path()).unwrap();
        let mut b = parsed(bot("a", vec![]));
        b.connectors = true;
        b.mcp_keys = Some(vec!["spacron-gmail".into(), "spacron-playwright".into(), "spacron-missing".into()]);
        let (path, mut keys) = run_mcp_config(dir.path(), &b, "run1", Duration::from_secs(7_200)).unwrap();
        keys.sort();
        assert_eq!(keys, ["spacron-gmail", "spacron-playwright"]);
        assert!(!std::fs::read_to_string(&path).unwrap().contains("spacron-linear"));
        b.mcp_keys = Some(vec![]);
        assert!(run_mcp_config(dir.path(), &b, "run2", Duration::from_secs(7_200)).is_none());
        b.mcp_keys = None;
        assert_eq!(run_mcp_config(dir.path(), &b, "run3", Duration::from_secs(7_200)).unwrap().1.len(), 3, "older bots keep every connector");
        b.connectors = false;
        assert!(run_mcp_config(dir.path(), &b, "run4", Duration::from_secs(7_200)).is_none());
    }

    #[test]
    fn attachments_are_saved_in_the_bot_folder_and_only_those_can_be_sent() {
        use base64::Engine;
        let dir = tempfile::tempdir().unwrap();
        let png = base64::engine::general_purpose::STANDARD.encode([0x89, b'P', b'N', b'G', 1, 2, 3]);
        let saved = attach(json!({ "botId": "a", "name": "../../etc/My Photo!.png", "data": png }), dir.path()).unwrap();
        let rel = saved["path"].as_str().unwrap().to_string();
        assert!(rel.starts_with("attachments/") && rel.ends_with("-My Photo_.png"), "{rel}");
        assert!(home(dir.path(), "a").join(&rel).is_file());
        assert_eq!(checked_attachments(dir.path(), "a", &json!({ "attachments": [rel] })).unwrap().len(), 1);
        for bad in ["../../etc/passwd", "attachments/../../x", "attachments/", "notes.md", "attachments/missing.png"] {
            assert!(checked_attachments(dir.path(), "a", &json!({ "attachments": [bad] })).is_err(), "{bad}");
        }
        assert!(checked_attachments(dir.path(), "b", &json!({ "attachments": [rel] })).is_err(), "another bot's file");
        let preview = file(json!({ "botId": "a", "path": rel }), dir.path()).unwrap();
        assert_eq!(preview["mime"], "image/png");
        let big = base64::engine::general_purpose::STANDARD.encode(vec![0u8; MAX_ATTACHMENT_BYTES + 1]);
        assert!(attach(json!({ "botId": "a", "name": "big.bin", "data": big }), dir.path()).is_err());
        assert!(attach(json!({ "botId": "../x", "name": "a", "data": png }), dir.path()).is_err());
    }

    #[test]
    fn the_prompt_lists_attached_files() {
        let b = parsed(bot("a", vec![]));
        let p = run_prompt_with(&b, "", Some("what is in this?"), &["attachments/1234abcd-photo.png".into()]);
        assert!(p.ends_with("- attachments/1234abcd-photo.png\n"));
        assert!(p.find("what is in this?").unwrap() < p.find("attachments/1234abcd").unwrap());
    }

    #[test]
    fn run_now_needs_a_synced_bot() {
        let dir = tempfile::tempdir().unwrap();
        assert!(run_now(json!({ "id": "nope" }), dir.path()).is_err());
    }

    #[test]
    fn research_bots_answer_with_inline_html_and_others_write_files() {
        let mut b = parsed(bot("a", vec![]));
        b.chat_visuals = true;
        let research = bot_prompt(&b);
        assert!(research.contains("```spacron-html") && !research.contains("::spacron-visual{file="), "research cannot write the page");
        assert!(research.contains("--chart-1"), "research keeps the styling rules");
        b.access = Access::Folder;
        assert!(bot_prompt(&b).contains("::spacron-visual{file="));
        b.chat_visuals = false;
        assert!(!bot_prompt(&b).contains("::spacron-visual") && !bot_prompt(&b).contains("spacron-html"));
    }

    #[test]
    fn an_inline_html_block_becomes_a_saved_page_and_a_directive() {
        let dir = tempfile::tempdir().unwrap();
        let reply = "Intro\n```spacron-html title=\"Usage\"\n<p>hi</p>\n```\nDone";
        let out = inline_visuals(dir.path(), "b1", reply);
        assert!(out.starts_with("Intro\n::spacron-visual{file=\"inline-") && out.ends_with("\" title=\"Usage\"}\nDone"), "{out}");
        assert_eq!(inline_visuals(dir.path(), "b1", reply), out, "same page, same name");
        let name = out.split("file=\"").nth(1).unwrap().split('"').next().unwrap();
        assert!(visual_name_ok(name));
        assert_eq!(visual_page(dir.path(), "b1", name).unwrap()["text"], "<p>hi</p>");
        // Unclosed or empty blocks and ordinary code fences are left alone.
        for same in ["```spacron-html\n<p>x</p>", "```spacron-html\n```", "```html\n<p>x</p>\n```", "plain"] {
            assert_eq!(inline_visuals(dir.path(), "b1", same), same);
        }
    }

    #[test]
    fn only_pages_saved_during_the_run_are_offered() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["chart.html", "notes.txt", ".hidden.html"] {
            std::fs::write(dir.path().join(name), "x").unwrap();
        }
        let now = now_ms();
        assert_eq!(visuals_made(dir.path(), now - 5000, now + 5000), vec!["chart.html".to_string()]);
        assert!(visuals_made(dir.path(), now + 60_000, now + 90_000).is_empty());
        assert!(visuals_made(&dir.path().join("none"), 0, now).is_empty());
    }

    #[test]
    fn a_visual_is_read_back_by_bare_name_only() {
        let dir = tempfile::tempdir().unwrap();
        let folder = home(dir.path(), "b1").join("visuals");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("chart-1.html"), "<p>hi</p>").unwrap();
        std::fs::write(home(dir.path(), "b1").join("secret.html"), "no").unwrap();
        let ask = |p: &str| file(json!({ "botId": "b1", "path": p }), dir.path());
        assert_eq!(ask("visuals/chart-1.html").unwrap()["text"], "<p>hi</p>");
        for bad in ["visuals/../secret.html", "visuals/a/b.html", "visuals/.x.html", "visuals/chart-1.js", "visuals/gone.html", "visuals/"] {
            assert!(ask(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn run_mcp_config_tags_spacron_mcp_url_with_bot_browser_mode() {
        let dir = tempfile::tempdir().unwrap();
        let bots_dir = super::dir(dir.path());
        std::fs::create_dir_all(&bots_dir).unwrap();
        std::fs::write(
            bots_dir.join("mcp.json"),
            json!({
                "mcpServers": {
                    "spacron-mcp": { "type": "sse", "url": "http://127.0.0.1:43123/sse?token=abc" }
                }
            })
            .to_string(),
        )
        .unwrap();

        let mut b = parsed(bot("b1", vec![]));
        b.name = "Digest Bot".into();
        b.connectors = true;
        b.mcp_keys = Some(vec!["spacron-mcp".into()]);

        let read_url = |b: &BoxBot, run_id: &str| {
            let (path, _) = run_mcp_config(dir.path(), b, run_id, Duration::from_secs(7_200)).unwrap();
            let text = std::fs::read_to_string(&path).unwrap();
            let _ = std::fs::remove_file(&path);
            assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["mcpServers"]["spacron-mcp"]["timeout"], 7_200_000, "a tool call may last as long as the run");
            serde_json::from_str::<Value>(&text).unwrap()["mcpServers"]["spacron-mcp"]["url"]
                .as_str()
                .unwrap()
                .to_string()
        };

        let off = read_url(&b, "run-1");
        assert!(off.contains("token=abc&botId=b1&botRunId=run-1&botBrowser=off&botName=Digest%20Bot"), "{off}");

        b.browser = true;
        let hidden = read_url(&b, "run-2");
        assert!(hidden.contains("botBrowser=hidden"), "{hidden}");

        b.browser_visible = true;
        let visible = read_url(&b, "run-3");
        assert!(visible.contains("botBrowser=visible"), "{visible}");
    }

    #[test]
    fn soul_md_is_synced_to_home_injected_into_prompt_and_removed_when_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let mut with_soul = bot("soul-bot", vec![]);
        with_soul["soul"] = json!("  # Identity\nDirect and candid.  ");
        sync(json!({ "bots": [with_soul] }), dir.path()).unwrap();

        let soul_path = home(dir.path(), "soul-bot").join("SOUL.md");
        assert_eq!(std::fs::read_to_string(&soul_path).unwrap(), "# Identity\nDirect and candid.\n");

        let mut b = parsed(bot("soul-bot", vec![]));
        assert!(!bot_prompt(&b).contains("SOUL.md"));
        b.soul = Some("# Identity\nDirect and candid.".into());
        let prompt = bot_prompt(&b);
        assert!(prompt.contains("Your soul (SOUL.md"));
        assert!(prompt.contains("Direct and candid."));

        // Clearing soul deletes the file from the bot's home folder.
        sync(json!({ "bots": [bot("soul-bot", vec![])] }), dir.path()).unwrap();
        assert!(!soul_path.exists());

        // Oversized SOUL.md is rejected on sync.
        let mut huge = bot("soul-bot", vec![]);
        huge["soul"] = json!("a".repeat(MAX_SOUL + 1));
        assert!(sync(json!({ "bots": [huge] }), dir.path()).is_err());
    }

    #[test]
    fn bot_builder_proposals_load_companion_soul_md_files_safely() {
        let dir = tempfile::tempdir().unwrap();
        let mut builder = parsed(bot("builder", vec![]));
        builder.can_create_bots = true;
        builder.access = Access::Folder;
        let new_bots = home(dir.path(), "builder").join("new-bots");
        std::fs::create_dir_all(&new_bots).unwrap();

        // 1. Sibling <stem>.soul.md picked up automatically and cleaned up.
        std::fs::write(new_bots.join("digest.json"), json!({ "name": "Digest", "instructions": "Read news." }).to_string()).unwrap();
        std::fs::write(new_bots.join("digest.soul.md"), "# Identity\nCrisp morning briefer.\n").unwrap();

        // 2. Explicit soulFile referenced in JSON.
        std::fs::write(new_bots.join("coach.json"), json!({ "name": "Coach", "instructions": "Drill daily.", "soulFile": "coach-persona.md" }).to_string()).unwrap();
        std::fs::write(new_bots.join("coach-persona.md"), "# Voice\nTough but fair.\n").unwrap();

        // 3. Path traversal in soulFile is ignored, leaving inline soul intact (or omitted).
        std::fs::write(home(dir.path(), "builder").join("secret.md"), "DO NOT READ").unwrap();
        std::fs::write(new_bots.join("bad.json"), json!({ "name": "Safe", "instructions": "Work.", "soulFile": "../secret.md" }).to_string()).unwrap();

        collect_proposals(dir.path(), &builder);
        let queued = proposals(dir.path());
        assert_eq!(queued.len(), 3);

        let by_name = |n: &str| queued.iter().find(|p| p["spec"]["name"] == n).unwrap()["spec"].clone();
        assert_eq!(by_name("Digest")["soul"], "# Identity\nCrisp morning briefer.");
        assert_eq!(by_name("Coach")["soul"], "# Voice\nTough but fair.");
        assert!(by_name("Coach").get("soulFile").is_none());
        assert!(by_name("Safe").get("soul").is_none());
        assert!(!new_bots.join("digest.soul.md").exists());
        assert!(!new_bots.join("coach-persona.md").exists());
        assert!(home(dir.path(), "builder").join("secret.md").exists());
    }
}
