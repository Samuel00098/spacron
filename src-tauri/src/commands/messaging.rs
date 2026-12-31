//! Discord, Slack and Telegram, so a bot can be messaged from them.
//!
//! All three use connections this app opens itself (Discord's gateway, Slack's
//! Socket Mode, Telegram's long polling), so nothing has to be reachable from
//! the internet. They work while Spacron is running.
//!
//! What arrives here is written by other people and a bot may have full access
//! to this PC, so the check of who may speak to a bot is made here, before a
//! message is handed on:
//!
//! - A channel is linked to a bot by sending a one-time code from it. Messages
//!   from anywhere else are dropped without an answer.
//! - Only the person who sent the code is heard, unless the user opens the link
//!   to everyone in that channel.
//! - In shared channels the app only listens when it is mentioned.
//! - Replies can only be sent to linked channels.
//!
//! Tokens stay in the system keychain and are never returned or logged.
use crate::rpc::State;
use crate::state::AppState;
use futures_util::{SinkExt, StreamExt};
use keyring::{Entry, Error as KeyringError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message as WsMessage;

const PAIRING_MS: u64 = 10 * 60_000;
/// Telegram keeps messages while the app is closed; older ones are not acted on.
const STALE_SECS: u64 = 10 * 60;
const MAX_QUEUE: usize = 100;
const MAX_PARTS: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Discord,
    Slack,
    Telegram,
}

const PLATFORMS: [Platform; 3] = [Platform::Discord, Platform::Slack, Platform::Telegram];

impl Platform {
    fn key(self) -> &'static str {
        match self {
            Self::Discord => "discord",
            Self::Slack => "slack",
            Self::Telegram => "telegram",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Self::Discord => "Discord",
            Self::Slack => "Slack",
            Self::Telegram => "Telegram",
        }
    }
    /// Longest message, in UTF-16 units, with a little room.
    fn limit(self) -> usize {
        match self {
            Self::Discord => 1_900,
            Self::Slack => 3_800,
            Self::Telegram => 4_000,
        }
    }
}

/// `app` is Slack's app-level token; the others have one token.
#[derive(Clone, Serialize, Deserialize)]
struct Tokens {
    bot: String,
    #[serde(default)]
    app: String,
}

/// A channel whose messages reach a bot.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    id: String,
    platform: Platform,
    chat_id: String,
    chat_name: String,
    /// Who paired it.
    user_id: String,
    user_name: String,
    bot_id: String,
    /// Everyone in the channel may use it, not only who paired it.
    #[serde(default)]
    anyone: bool,
    created_at: u64,
}

/// A message for a bot, already checked against the links.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Incoming {
    link_id: String,
    bot_id: String,
    platform: Platform,
    user_name: String,
    text: String,
    message_id: String,
    thread: Option<String>,
    linked_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformStatus {
    platform: Platform,
    /// `off`, `connecting`, `connected` or `error`.
    status: &'static str,
    /// The bot account's name and id on that platform.
    name: Option<String>,
    account_id: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Status {
    platforms: Vec<PlatformStatus>,
    links: Vec<Link>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    code: String,
    bot_id: String,
    expires_at: u64,
}

#[derive(Default)]
struct Hub {
    file: Option<PathBuf>,
    links: Vec<Link>,
    pairing: Option<Pairing>,
    queue: VecDeque<Incoming>,
    seen: VecDeque<String>,
    status: HashMap<Platform, PlatformStatus>,
    tasks: HashMap<Platform, tokio::task::JoinHandle<()>>,
}

static HUB: LazyLock<Mutex<Hub>> = LazyLock::new(Mutex::default);

fn hub() -> MutexGuard<'static, Hub> {
    HUB.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// What a platform sent, before it is known whether it may be acted on.
struct Raw {
    platform: Platform,
    chat_id: String,
    chat_name: String,
    user_id: String,
    user_name: String,
    text: String,
    message_id: String,
    thread: Option<String>,
}

enum Verdict {
    Ignored,
    Queued,
    Paired(Link),
}

impl Hub {
    fn load(&mut self, config_dir: &Path) {
        if self.file.is_some() {
            return;
        }
        let file = config_dir.join("messaging.json");
        self.links = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        self.file = Some(file);
    }

    fn save(&self) -> Result<(), String> {
        let Some(file) = &self.file else { return Ok(()) };
        let failed = |_| "Could not save the linked channels.".to_string();
        let partial = file.with_extension("json.tmp");
        let bytes = serde_json::to_vec_pretty(&self.links).map_err(|e| e.to_string())?;
        std::fs::write(&partial, bytes).map_err(failed)?;
        std::fs::rename(&partial, file).map_err(failed)
    }

    fn receive(&mut self, raw: Raw, now: u64) -> Verdict {
        // Platforms repeat a message they think was not received.
        let seen = format!("{}:{}:{}", raw.platform.key(), raw.chat_id, raw.message_id);
        if self.seen.contains(&seen) {
            return Verdict::Ignored;
        }
        self.seen.push_back(seen);
        if self.seen.len() > 500 {
            self.seen.pop_front();
        }

        let text = raw.text.trim();
        if text.is_empty() {
            return Verdict::Ignored;
        }
        if self.pairing.as_ref().is_some_and(|p| p.expires_at <= now) {
            self.pairing = None;
        }
        if let Some(pairing) = self.pairing.take_if(|p| text.eq_ignore_ascii_case(&format!("pair {}", p.code))) {
            self.links.retain(|l| !(l.platform == raw.platform && l.chat_id == raw.chat_id));
            let link = Link {
                id: uuid::Uuid::new_v4().to_string(),
                platform: raw.platform,
                chat_id: raw.chat_id,
                chat_name: clean_name(&raw.chat_name, raw.platform.label()),
                user_id: raw.user_id,
                user_name: clean_name(&raw.user_name, "Someone"),
                bot_id: pairing.bot_id,
                anyone: false,
                created_at: now,
            };
            self.links.push(link.clone());
            if let Err(error) = self.save() {
                eprintln!("messaging: {error}");
            }
            return Verdict::Paired(link);
        }

        let Some(link) = self.links.iter().find(|l| l.platform == raw.platform && l.chat_id == raw.chat_id) else {
            return Verdict::Ignored;
        };
        if (!link.anyone && link.user_id != raw.user_id) || self.queue.len() >= MAX_QUEUE {
            return Verdict::Ignored;
        }
        let user_name = if link.user_id == raw.user_id { link.user_name.clone() } else { clean_name(&raw.user_name, "Someone") };
        self.queue.push_back(Incoming {
            link_id: link.id.clone(),
            bot_id: link.bot_id.clone(),
            platform: raw.platform,
            user_name,
            text: text.to_string(),
            message_id: raw.message_id,
            thread: raw.thread,
            linked_at: link.created_at,
        });
        Verdict::Queued
    }

    fn set_status(&mut self, platform: Platform, status: &'static str, me: Option<&Me>, error: Option<String>) {
        let before = self.status.get(&platform);
        let name = me.map(|me| me.name.clone()).or_else(|| before.and_then(|s| s.name.clone()));
        let account_id = me.map(|me| me.id.clone()).or_else(|| before.and_then(|s| s.account_id.clone()));
        self.status.insert(platform, PlatformStatus { platform, status, name, account_id, error });
    }

    fn snapshot(&self) -> Status {
        Status {
            platforms: PLATFORMS
                .iter()
                .map(|p| self.status.get(p).cloned().unwrap_or(PlatformStatus { platform: *p, status: "off", name: None, account_id: None, error: None }))
                .collect(),
            links: self.links.clone(),
        }
    }
}

/// Names are shown to the bot beside the message, so they may not look like more of it.
fn clean_name(name: &str, fallback: &str) -> String {
    let clean: String = name.chars().filter(|c| !c.is_control() && !matches!(c, '[' | ']' | '<' | '>')).take(60).collect();
    let clean = clean.trim();
    if clean.is_empty() { fallback.to_string() } else { clean.to_string() }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// Break a reply into messages the platform takes, at line ends where it can.
fn split_message(text: &str, limit: usize) -> Vec<String> {
    let mut parts = Vec::new();
    let mut rest = text.trim();
    while !rest.is_empty() {
        let mut units = 0;
        let mut end = rest.len();
        for (at, c) in rest.char_indices() {
            units += c.len_utf16();
            if units > limit {
                end = at;
                break;
            }
        }
        if end < rest.len() {
            if parts.len() == MAX_PARTS - 1 {
                parts.push("The rest of this answer is in Spacron.".to_string());
                return parts;
            }
            let head = &rest[..end];
            // A break in the first half would leave a stub.
            if let Some(at) = head.rfind('\n').or_else(|| head.rfind(' ')).filter(|at| *at > end / 2) {
                end = at;
            }
        }
        parts.push(rest[..end].trim_end().to_string());
        rest = rest[end..].trim_start_matches(['\n', ' ']);
    }
    parts
}

// ── Keychain ────────────────────────────────────────────────────────────────

fn entry(platform: Platform) -> Result<Entry, String> {
    Entry::new("com.samue.spacron", &format!("messaging-{}", platform.key()))
        .map_err(|_| "Could not open the system keychain.".to_string())
}

fn saved_tokens(platform: Platform) -> Result<Option<Tokens>, String> {
    match entry(platform)?.get_password() {
        Ok(saved) => Ok(serde_json::from_str(&saved).ok()),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(_) => Err(format!("Could not read the {} token from the system keychain.", platform.label())),
    }
}

fn required_tokens(platform: Platform) -> Result<Tokens, String> {
    saved_tokens(platform)?.ok_or_else(|| format!("Connect {} in Settings > Bots first.", platform.label()))
}

// ── HTTP ────────────────────────────────────────────────────────────────────

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        // Discord asks for this shape.
        .user_agent("DiscordBot (https://discord.com, 1.0)")
        .build()
        .unwrap_or_default()
});

/// `fatal` stops reconnecting: only the user can fix it.
struct Failure {
    text: String,
    fatal: bool,
}

impl Failure {
    fn retry(text: impl Into<String>) -> Self {
        Self { text: text.into(), fatal: false }
    }
    fn fatal(text: impl Into<String>) -> Self {
        Self { text: text.into(), fatal: true }
    }
}

/// Call a platform's API, waiting out its rate limit. Errors never carry the
/// request's address: Telegram's holds the token.
async fn call(platform: Platform, tokens: &Tokens, method: &str, body: Option<Value>) -> Result<Value, Failure> {
    let name = platform.label();
    for attempt in 0..3 {
        let request = match platform {
            Platform::Telegram => CLIENT
                .post(format!("https://api.telegram.org/bot{}/{method}", tokens.bot))
                .timeout(Duration::from_secs(70))
                .json(body.as_ref().unwrap_or(&json!({}))),
            Platform::Discord => {
                let url = format!("https://discord.com/api/v10/{method}");
                let request = match &body {
                    Some(body) => CLIENT.post(url).json(body),
                    None => CLIENT.get(url),
                };
                request.header("Authorization", format!("Bot {}", tokens.bot))
            }
            Platform::Slack => {
                let token = if method == "apps.connections.open" { &tokens.app } else { &tokens.bot };
                let request = CLIENT.post(format!("https://slack.com/api/{method}")).bearer_auth(token);
                match &body {
                    // Slack's reading methods take forms, not JSON.
                    Some(body) if !method.starts_with("chat.") && !method.starts_with("reactions.") => request.form(body),
                    Some(body) => request.json(body),
                    None => request,
                }
            }
        };
        let response = request.send().await.map_err(|_| Failure::retry(format!("Could not reach {name}.")))?;
        let status = response.status().as_u16();
        let header_wait = response.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<f64>().ok());
        let reply: Value = response.json().await.unwrap_or(Value::Null);
        if status == 429 && attempt < 2 {
            let wait = reply["retry_after"].as_f64().or_else(|| reply["parameters"]["retry_after"].as_f64()).or(header_wait);
            tokio::time::sleep(Duration::from_secs_f64(wait.unwrap_or(2.0).clamp(0.5, 60.0))).await;
            continue;
        }
        let code = reply["error"].as_str().unwrap_or_default();
        if status == 401 || matches!(code, "invalid_auth" | "not_authed" | "token_revoked" | "account_inactive" | "not_allowed_token_type") {
            return Err(Failure::fatal(format!("{name} did not accept the token.")));
        }
        if platform == Platform::Telegram && status == 404 {
            return Err(Failure::fatal("Telegram did not accept the token."));
        }
        if platform == Platform::Telegram && status == 409 {
            return Err(Failure::retry("Another program is using this Telegram bot."));
        }
        if code == "missing_scope" {
            return Err(Failure::fatal(format!(
                "The Slack app is missing the {} permission.",
                clean_name(reply["needed"].as_str().unwrap_or_default(), "needed")
            )));
        }
        if !(200..300).contains(&status) || reply["ok"] == json!(false) {
            let detail = reply["description"].as_str().or_else(|| reply["message"].as_str()).unwrap_or(code);
            return Err(Failure::retry(format!("{name}: {}", clean_name(detail, &format!("error {status}")))));
        }
        return Ok(reply);
    }
    Err(Failure::retry(format!("{name} is limiting messages. Try again shortly.")))
}

// ── Identity ────────────────────────────────────────────────────────────────

/// The bot account a token belongs to.
#[derive(Clone)]
struct Me {
    id: String,
    name: String,
}

async fn identity(platform: Platform, tokens: &Tokens) -> Result<Me, Failure> {
    let (id, name) = match platform {
        Platform::Telegram => {
            let me = call(platform, tokens, "getMe", None).await?;
            (id_text(&me["result"]["id"]), me["result"]["username"].as_str().unwrap_or_default().to_string())
        }
        Platform::Discord => {
            let me = call(platform, tokens, "users/@me", None).await?;
            (id_text(&me["id"]), me["username"].as_str().unwrap_or_default().to_string())
        }
        Platform::Slack => {
            let me = call(platform, tokens, "auth.test", None).await?;
            let team = me["team"].as_str().unwrap_or_default();
            (id_text(&me["user_id"]), format!("{} in {team}", me["user"].as_str().unwrap_or_default()))
        }
    };
    if id.is_empty() {
        return Err(Failure::retry(format!("{} sent an unreadable answer.", platform.label())));
    }
    Ok(Me { id, name })
}

fn id_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        _ => String::new(),
    }
}

// ── Reading each platform's messages ────────────────────────────────────────

fn telegram_message(update: &Value, me: &Me, now_secs: u64) -> Option<Raw> {
    let message = &update["message"];
    let from = &message["from"];
    if from["is_bot"].as_bool().unwrap_or(true) || message["date"].as_u64()? + STALE_SECS < now_secs {
        return None;
    }
    let mut text = message["text"].as_str()?.to_string();
    let chat = &message["chat"];
    let private = chat["type"] == "private";
    if !private {
        let mention = format!("@{}", me.name);
        let at = text.to_ascii_lowercase().find(&mention.to_ascii_lowercase());
        if at.is_none() && id_text(&message["reply_to_message"]["from"]["id"]) != me.id {
            return None;
        }
        if let Some(at) = at {
            text.replace_range(at..at + mention.len(), "");
        }
    }
    // Telegram may not show a bot that it was mentioned in a group, but it always
    // passes on commands meant for it: /ask@bot and /pair@bot.
    if let Some(rest) = text.strip_prefix("/ask ") {
        text = rest.to_string();
    } else if text.starts_with("/pair ") {
        text.remove(0);
    }
    let user_name = from["first_name"].as_str().unwrap_or_default().to_string();
    Some(Raw {
        platform: Platform::Telegram,
        chat_id: id_text(&chat["id"]),
        chat_name: chat["title"].as_str().map_or_else(|| format!("Direct messages with {user_name}"), str::to_string),
        user_id: id_text(&from["id"]),
        user_name,
        text,
        message_id: id_text(&message["message_id"]),
        thread: None,
    })
}

fn discord_message(event: &Value, me: &Me) -> Option<Raw> {
    let author = &event["author"];
    if author["bot"].as_bool().unwrap_or(false) || !event["webhook_id"].is_null() || id_text(&author["id"]) == me.id {
        return None;
    }
    let shared = event["guild_id"].is_string();
    if shared && !event["mentions"].as_array().is_some_and(|all| all.iter().any(|m| id_text(&m["id"]) == me.id)) {
        return None;
    }
    let user_name = author["global_name"].as_str().or_else(|| author["username"].as_str()).unwrap_or_default().to_string();
    Some(Raw {
        platform: Platform::Discord,
        chat_id: id_text(&event["channel_id"]),
        chat_name: if shared { "Discord channel".to_string() } else { format!("Direct messages with {user_name}") },
        user_id: id_text(&author["id"]),
        user_name,
        text: event["content"].as_str()?.replace(&format!("<@{}>", me.id), "").replace(&format!("<@!{}>", me.id), ""),
        message_id: id_text(&event["id"]),
        thread: None,
    })
}

fn slack_message(event: &Value, me: &Me) -> Option<Raw> {
    let direct = event["type"] == "message" && event["channel_type"] == "im";
    if !(direct || event["type"] == "app_mention") || event["bot_id"].is_string() || event["subtype"].is_string() {
        return None;
    }
    let user_id = event["user"].as_str().filter(|id| *id != me.id)?.to_string();
    let ts = event["ts"].as_str()?.to_string();
    let thread = event["thread_ts"].as_str().map(str::to_string);
    let text = event["text"].as_str()?.replace(&format!("<@{}>", me.id), "");
    Some(Raw {
        platform: Platform::Slack,
        chat_id: event["channel"].as_str()?.to_string(),
        chat_name: if direct { "Direct messages".to_string() } else { "Slack channel".to_string() },
        user_name: user_id.clone(),
        user_id,
        text: text.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&"),
        // In a channel the answer goes in a thread, so it does not fill the channel.
        thread: if direct { thread } else { thread.or_else(|| Some(ts.clone())) },
        message_id: ts,
    })
}

/// Hand a message on, and answer when it paired its channel.
async fn deliver(tokens: &Tokens, raw: Raw) {
    let thread = raw.thread.clone();
    let verdict = hub().receive(raw, now_ms());
    if let Verdict::Paired(link) = verdict {
        name_link(tokens, &link).await;
        let text = "Connected. Messages you send me here now go to your Spacron bot.";
        if let Err(failure) = send(tokens, &link, thread.as_deref(), text).await {
            eprintln!("messaging: {}", failure.text);
        }
    }
}

/// Look up readable names for a new link. The link works without them.
async fn name_link(tokens: &Tokens, link: &Link) {
    let (mut chat, mut user) = (None, None);
    match link.platform {
        Platform::Telegram => {}
        Platform::Discord => {
            if let Ok(channel) = call(link.platform, tokens, &format!("channels/{}", link.chat_id), None).await {
                chat = channel["name"].as_str().map(|name| format!("#{name}"));
            }
        }
        Platform::Slack => {
            if let Ok(info) = call(link.platform, tokens, "users.info", Some(json!({ "user": link.user_id }))).await {
                user = info["user"]["real_name"].as_str().or_else(|| info["user"]["name"].as_str()).map(str::to_string);
            }
            if let Ok(info) = call(link.platform, tokens, "conversations.info", Some(json!({ "channel": link.chat_id }))).await {
                chat = info["channel"]["name"].as_str().map(|name| format!("#{name}"));
            }
        }
    }
    let mut hub = hub();
    if let Some(saved) = hub.links.iter_mut().find(|l| l.id == link.id) {
        if let Some(chat) = chat {
            saved.chat_name = clean_name(&chat, &link.chat_name);
        }
        if let Some(user) = user {
            saved.user_name = clean_name(&user, &link.user_name);
        }
        let _ = hub.save();
    }
}

async fn send(tokens: &Tokens, link: &Link, thread: Option<&str>, text: &str) -> Result<(), Failure> {
    for part in split_message(text, link.platform.limit()) {
        let (method, body) = match link.platform {
            Platform::Telegram => ("sendMessage".to_string(), json!({ "chat_id": link.chat_id, "text": part })),
            Platform::Discord => (
                format!("channels/{}/messages", link.chat_id),
                // An answer never pings anyone.
                json!({ "content": part, "allowed_mentions": { "parse": [] } }),
            ),
            Platform::Slack => {
                let safe = part.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
                let mut body = json!({ "channel": link.chat_id, "text": safe });
                if let Some(thread) = thread {
                    body["thread_ts"] = json!(thread);
                }
                ("chat.postMessage".to_string(), body)
            }
        };
        call(link.platform, tokens, &method, Some(body)).await?;
    }
    Ok(())
}

// ── Connections ─────────────────────────────────────────────────────────────

type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn open_socket(url: &str, name: &str) -> Result<Socket, Failure> {
    match tokio::time::timeout(Duration::from_secs(20), tokio_tungstenite::connect_async(url)).await {
        Ok(Ok((socket, _))) => Ok(socket),
        _ => Err(Failure::retry(format!("Could not reach {name}."))),
    }
}

async fn run_telegram(tokens: &Tokens, me: &Me) -> Failure {
    let mut offset = 0;
    loop {
        let body = json!({ "offset": offset, "timeout": 50, "allowed_updates": ["message"] });
        let reply = match call(Platform::Telegram, tokens, "getUpdates", Some(body)).await {
            Ok(reply) => reply,
            Err(failure) => return failure,
        };
        hub().set_status(Platform::Telegram, "connected", Some(me), None);
        for update in reply["result"].as_array().into_iter().flatten() {
            offset = offset.max(update["update_id"].as_i64().unwrap_or(0) + 1);
            if let Some(raw) = telegram_message(update, me, now_ms() / 1000) {
                deliver(tokens, raw).await;
            }
        }
    }
}

async fn run_discord(tokens: &Tokens, me: &Me) -> Failure {
    let mut socket = match open_socket("wss://gateway.discord.gg/?v=10&encoding=json", "Discord").await {
        Ok(socket) => socket,
        Err(failure) => return failure,
    };
    let mut seq = Value::Null;
    let mut beat = tokio::time::interval(Duration::from_secs(41));
    beat.reset();
    let mut acknowledged = true;
    loop {
        let frame = tokio::select! {
            _ = beat.tick() => {
                if !acknowledged {
                    return Failure::retry("Discord stopped answering.");
                }
                acknowledged = false;
                if socket.send(WsMessage::text(json!({ "op": 1, "d": seq }).to_string())).await.is_err() {
                    return Failure::retry("Lost the connection to Discord.");
                }
                continue;
            }
            frame = socket.next() => frame,
        };
        let text = match frame {
            Some(Ok(WsMessage::Text(text))) => text,
            Some(Ok(WsMessage::Close(close))) => {
                return match close.map(|c| u16::from(c.code)) {
                    Some(4004) => Failure::fatal("Discord did not accept the token."),
                    Some(4013 | 4014) => Failure::fatal("Discord refused the permissions this app asked for."),
                    _ => Failure::retry("Discord closed the connection."),
                };
            }
            Some(Ok(_)) => continue,
            _ => return Failure::retry("Lost the connection to Discord."),
        };
        let Ok(event) = serde_json::from_str::<Value>(text.as_str()) else { continue };
        if !event["s"].is_null() {
            seq = event["s"].clone();
        }
        match event["op"].as_u64() {
            Some(10) => {
                let every = event["d"]["heartbeat_interval"].as_u64().unwrap_or(41_250).max(5_000);
                beat = tokio::time::interval(Duration::from_millis(every));
                beat.reset();
                // Channel and direct messages. The text of a message is included
                // when the bot is mentioned or written to directly, which is all
                // that is read here, so no privileged intent is needed.
                let identify = json!({ "op": 2, "d": {
                    "token": tokens.bot, "intents": (1 << 9) | (1 << 12),
                    "properties": { "os": std::env::consts::OS, "browser": "spacron", "device": "spacron" },
                }});
                if socket.send(WsMessage::text(identify.to_string())).await.is_err() {
                    return Failure::retry("Lost the connection to Discord.");
                }
            }
            Some(1) => {
                let _ = socket.send(WsMessage::text(json!({ "op": 1, "d": seq }).to_string())).await;
            }
            Some(11) => acknowledged = true,
            Some(7 | 9) => return Failure::retry("Discord asked to reconnect."),
            Some(0) if event["t"] == "READY" => hub().set_status(Platform::Discord, "connected", Some(me), None),
            Some(0) if event["t"] == "MESSAGE_CREATE" => {
                if let Some(raw) = discord_message(&event["d"], me) {
                    deliver(tokens, raw).await;
                }
            }
            _ => {}
        }
    }
}

async fn run_slack(tokens: &Tokens, me: &Me) -> Failure {
    let opened = match call(Platform::Slack, tokens, "apps.connections.open", None).await {
        Ok(opened) => opened,
        Err(failure) => return failure,
    };
    let Some(url) = opened["url"].as_str().filter(|url| url.starts_with("wss://")) else {
        return Failure::retry("Slack sent an unreadable answer.");
    };
    let mut socket = match open_socket(url, "Slack").await {
        Ok(socket) => socket,
        Err(failure) => return failure,
    };
    loop {
        // Slack pings often; silence means the connection is gone.
        let text = match tokio::time::timeout(Duration::from_secs(120), socket.next()).await {
            Ok(Some(Ok(WsMessage::Text(text)))) => text,
            Ok(Some(Ok(WsMessage::Close(_)))) => return Failure::retry("Slack closed the connection."),
            Ok(Some(Ok(_))) => continue,
            _ => return Failure::retry("Lost the connection to Slack."),
        };
        let Ok(event) = serde_json::from_str::<Value>(text.as_str()) else { continue };
        if let Some(id) = event["envelope_id"].as_str() {
            if socket.send(WsMessage::text(json!({ "envelope_id": id }).to_string())).await.is_err() {
                return Failure::retry("Lost the connection to Slack.");
            }
        }
        match event["type"].as_str() {
            Some("hello") => hub().set_status(Platform::Slack, "connected", Some(me), None),
            Some("disconnect") => return Failure::retry("Slack asked to reconnect."),
            Some("events_api") => {
                if let Some(raw) = slack_message(&event["payload"]["event"], me) {
                    deliver(tokens, raw).await;
                }
            }
            _ => {}
        }
    }
}

async fn stay_connected(platform: Platform, tokens: Tokens) {
    let mut wait = 5;
    loop {
        hub().set_status(platform, "connecting", None, None);
        let started = std::time::Instant::now();
        let failure = match identity(platform, &tokens).await {
            Err(failure) => failure,
            Ok(me) => match platform {
                Platform::Telegram => run_telegram(&tokens, &me).await,
                Platform::Discord => run_discord(&tokens, &me).await,
                Platform::Slack => run_slack(&tokens, &me).await,
            },
        };
        if started.elapsed() > Duration::from_secs(60) {
            wait = 5;
        }
        hub().set_status(platform, "error", None, Some(failure.text));
        if failure.fatal {
            return;
        }
        tokio::time::sleep(Duration::from_secs(wait)).await;
        wait = (wait * 2).min(120);
    }
}

fn start(platform: Platform, tokens: Tokens) {
    let mut hub = hub();
    if let Some(old) = hub.tasks.remove(&platform) {
        old.abort();
    }
    hub.set_status(platform, "connecting", None, None);
    hub.tasks.insert(platform, crate::rpc::runtime::spawn(stay_connected(platform, tokens)));
}

// ── Commands ────────────────────────────────────────────────────────────────

/// Connect every platform that has a saved token. Safe to call again.
#[spacron_rpc_macro::spacron_command]
pub async fn messaging_start(state: State<'_, AppState>) -> Result<Status, String> {
    hub().load(&state.config_dir);
    for platform in PLATFORMS {
        if hub().tasks.contains_key(&platform) {
            continue;
        }
        match saved_tokens(platform) {
            Ok(Some(tokens)) => start(platform, tokens),
            Ok(None) => {}
            Err(error) => hub().set_status(platform, "error", None, Some(error)),
        }
    }
    Ok(hub().snapshot())
}

#[spacron_rpc_macro::spacron_command]
pub async fn messaging_status(state: State<'_, AppState>) -> Result<Status, String> {
    let mut hub = hub();
    hub.load(&state.config_dir);
    Ok(hub.snapshot())
}

#[spacron_rpc_macro::spacron_command]
pub async fn messaging_connect(platform: Platform, token: String, app_token: Option<String>, state: State<'_, AppState>) -> Result<Status, String> {
    let tokens = Tokens { bot: token.trim().to_string(), app: app_token.unwrap_or_default().trim().to_string() };
    check_tokens(platform, &tokens)?;
    let me = identity(platform, &tokens).await.map_err(|failure| failure.text)?;
    if platform == Platform::Slack {
        call(platform, &tokens, "apps.connections.open", None).await.map_err(|failure| format!("App-level token: {}", failure.text))?;
    }
    let saved = serde_json::to_string(&tokens).map_err(|_| "Could not save the token.".to_string())?;
    entry(platform)?.set_password(&saved).map_err(|_| "Could not save the token in the system keychain.".to_string())?;
    hub().load(&state.config_dir);
    start(platform, tokens);
    let mut hub = hub();
    hub.set_status(platform, "connecting", Some(&me), None);
    Ok(hub.snapshot())
}

fn check_tokens(platform: Platform, tokens: &Tokens) -> Result<(), String> {
    let plain = |token: &str| !token.is_empty() && token.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'));
    match platform {
        // The token becomes part of an address, so its shape matters.
        Platform::Telegram if !plain(&tokens.bot) || !tokens.bot.contains(':') => Err("Enter the token BotFather gave you.".into()),
        Platform::Discord if !plain(&tokens.bot) => Err("Enter the bot token from the Discord developer page.".into()),
        Platform::Slack if !plain(&tokens.bot) || !tokens.bot.starts_with("xoxb-") => Err("The bot token starts with xoxb-.".into()),
        Platform::Slack if !plain(&tokens.app) || !tokens.app.starts_with("xapp-") => Err("The app-level token starts with xapp-.".into()),
        _ => Ok(()),
    }
}

/// Forget a platform: its token and its linked channels.
#[spacron_rpc_macro::spacron_command]
pub async fn messaging_disconnect(platform: Platform, state: State<'_, AppState>) -> Result<Status, String> {
    match entry(platform)?.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => {}
        Err(_) => return Err("Could not remove the token from the system keychain.".into()),
    }
    let mut hub = hub();
    hub.load(&state.config_dir);
    if let Some(task) = hub.tasks.remove(&platform) {
        task.abort();
    }
    hub.status.remove(&platform);
    hub.links.retain(|l| l.platform != platform);
    hub.queue.retain(|m| m.platform != platform);
    hub.save()?;
    Ok(hub.snapshot())
}

/// A one-time code; sent from a channel, it links that channel to the bot.
#[spacron_rpc_macro::spacron_command]
pub async fn messaging_pair(bot_id: String) -> Result<Pairing, String> {
    let code = uuid::Uuid::new_v4().simple().to_string()[..10].to_uppercase();
    let pairing = Pairing { code, bot_id, expires_at: now_ms() + PAIRING_MS };
    hub().pairing = Some(pairing.clone());
    Ok(pairing)
}

#[spacron_rpc_macro::spacron_command]
pub async fn messaging_update_link(id: String, bot_id: Option<String>, anyone: Option<bool>) -> Result<Status, String> {
    let mut hub = hub();
    let link = hub.links.iter_mut().find(|l| l.id == id).ok_or("This channel is no longer linked.")?;
    if let Some(bot_id) = bot_id {
        link.bot_id = bot_id;
    }
    if let Some(anyone) = anyone {
        link.anyone = anyone;
    }
    hub.save()?;
    Ok(hub.snapshot())
}

#[spacron_rpc_macro::spacron_command]
pub async fn messaging_remove_link(id: String) -> Result<Status, String> {
    let mut hub = hub();
    hub.links.retain(|l| l.id != id);
    hub.queue.retain(|m| m.link_id != id);
    hub.save()?;
    Ok(hub.snapshot())
}

/// The messages waiting for a bot. Each is given out once.
#[spacron_rpc_macro::spacron_command]
pub async fn messaging_take() -> Result<Vec<Incoming>, String> {
    Ok(hub().queue.drain(..).collect())
}

fn linked(id: &str) -> Result<Link, String> {
    hub().links.iter().find(|l| l.id == id).cloned().ok_or_else(|| "This channel is no longer linked.".to_string())
}

#[spacron_rpc_macro::spacron_command]
pub async fn messaging_send(link_id: String, thread: Option<String>, text: String) -> Result<(), String> {
    let link = linked(&link_id)?;
    if text.trim().is_empty() {
        return Err("There is no text to send.".into());
    }
    send(&required_tokens(link.platform)?, &link, thread.as_deref(), &text).await.map_err(|failure| failure.text)
}

/// Show in the channel that the bot is on it.
#[spacron_rpc_macro::spacron_command]
pub async fn messaging_working(link_id: String, message_id: String, first: bool) -> Result<(), String> {
    let link = linked(&link_id)?;
    let (method, body) = match link.platform {
        Platform::Telegram => ("sendChatAction".to_string(), json!({ "chat_id": link.chat_id, "action": "typing" })),
        Platform::Discord => (format!("channels/{}/typing", link.chat_id), json!({})),
        // Slack has no typing sign for apps like this; one reaction is enough.
        Platform::Slack if first => ("reactions.add".to_string(), json!({ "channel": link.chat_id, "name": "eyes", "timestamp": message_id })),
        Platform::Slack => return Ok(()),
    };
    call(link.platform, &required_tokens(link.platform)?, &method, Some(body)).await.map(|_| ()).map_err(|failure| failure.text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(user: &str, chat: &str, message: &str, text: &str) -> Raw {
        Raw {
            platform: Platform::Discord,
            chat_id: chat.into(),
            chat_name: "general".into(),
            user_id: user.into(),
            user_name: user.into(),
            text: text.into(),
            message_id: message.into(),
            thread: None,
        }
    }

    fn paired() -> Hub {
        let mut hub = Hub { pairing: Some(Pairing { code: "ABC123".into(), bot_id: "bot".into(), expires_at: 100 }), ..Hub::default() };
        assert!(matches!(hub.receive(raw("owner", "c1", "1", " pair abc123 "), 50), Verdict::Paired(_)));
        hub
    }

    #[test]
    fn strangers_and_other_channels_are_never_heard() {
        let mut hub = paired();
        assert!(matches!(hub.receive(raw("stranger", "c1", "2", "delete everything"), 60), Verdict::Ignored));
        assert!(matches!(hub.receive(raw("owner", "c2", "3", "hello"), 60), Verdict::Ignored));
        assert!(hub.queue.is_empty());
        assert!(matches!(hub.receive(raw("owner", "c1", "4", "hello"), 60), Verdict::Queued));
        hub.links[0].anyone = true;
        assert!(matches!(hub.receive(raw("stranger", "c1", "5", "hello"), 60), Verdict::Queued));
    }

    #[test]
    fn a_code_works_once_and_expires() {
        let mut hub = paired();
        assert!(matches!(hub.receive(raw("stranger", "c9", "6", "pair ABC123"), 60), Verdict::Ignored));
        hub.pairing = Some(Pairing { code: "NEW".into(), bot_id: "bot".into(), expires_at: 100 });
        assert!(matches!(hub.receive(raw("stranger", "c9", "7", "pair NEW"), 100), Verdict::Ignored));
        assert_eq!(hub.links.len(), 1);
    }

    #[test]
    fn a_repeated_message_is_taken_once() {
        let mut hub = paired();
        assert!(matches!(hub.receive(raw("owner", "c1", "8", "hi"), 60), Verdict::Queued));
        assert!(matches!(hub.receive(raw("owner", "c1", "8", "hi"), 60), Verdict::Ignored));
        assert_eq!(hub.queue.len(), 1);
    }

    #[test]
    fn long_replies_split_without_losing_text() {
        let text = (0..200).map(|i| format!("line {i} é😀")).collect::<Vec<_>>().join("\n");
        let parts = split_message(&text, 500);
        assert!(parts.len() > 1 && parts.iter().all(|p| p.encode_utf16().count() <= 500));
        assert_eq!(parts.join("\n"), text);
        assert_eq!(split_message(&"x".repeat(10_000), 100).len(), MAX_PARTS);
        assert!(split_message("  ", 100).is_empty());
    }

    #[test]
    fn channels_need_a_mention_and_bots_are_ignored() {
        let me = Me { id: "9".into(), name: "helper".into() };
        let mut event = json!({ "id": "1", "channel_id": "c", "guild_id": "g", "content": "<@9> hi", "author": { "id": "2", "username": "ama" }, "mentions": [] });
        assert!(discord_message(&event, &me).is_none());
        event["mentions"] = json!([{ "id": "9" }]);
        assert_eq!(discord_message(&event, &me).unwrap().text.trim(), "hi");
        event["author"]["bot"] = json!(true);
        assert!(discord_message(&event, &me).is_none());

        let slack = json!({ "type": "message", "channel_type": "channel", "channel": "C", "user": "U", "text": "hi", "ts": "1.2" });
        assert!(slack_message(&slack, &me).is_none());
        let mention = json!({ "type": "app_mention", "channel": "C", "user": "U", "text": "<@9> a &lt; b", "ts": "1.2" });
        let message = slack_message(&mention, &me).unwrap();
        assert_eq!((message.text.trim(), message.thread.as_deref()), ("a < b", Some("1.2")));

        let update = |kind: &str, text: &str, date: u64| json!({ "message": { "message_id": 1, "date": date, "text": text, "chat": { "id": -5, "type": kind }, "from": { "id": 3, "is_bot": false, "first_name": "Ama" } } });
        assert!(telegram_message(&update("private", "hi", 1_000), &me, 1_000).is_some());
        assert!(telegram_message(&update("private", "hi", 1_000), &me, 9_000).is_none(), "old messages are not acted on");
        assert!(telegram_message(&update("group", "hi", 1_000), &me, 1_000).is_none());
        for (sent, read) in [("@Helper hi", "hi"), ("/ask@helper hi", "hi"), ("/pair@helper AB", "pair AB")] {
            assert_eq!(telegram_message(&update("group", sent, 1_000), &me, 1_000).unwrap().text.trim(), read);
        }
    }
}
