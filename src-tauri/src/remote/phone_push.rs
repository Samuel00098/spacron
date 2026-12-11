//! Phone push for box agents, so alerts still arrive with the laptop closed.
//!
//! The desktop forwards a paired phone's Expo push token with
//! `box_phone_register`; when a box agent reports `done`, `needs_input` or
//! `failed` (see `box_agents::report`) the server sends the push itself.
//! Registry lives in `<workspace>/.spacron/phone-push.json`.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::automations::{read_json, write_json};

const MAX_TOKENS: usize = 16;
const EXPO_PUSH_URL: &str = "https://exp.host/--/api/v2/push/send";

#[derive(Default, Serialize, Deserialize)]
struct Registry {
    #[serde(default)]
    tokens: Vec<String>,
}

fn path(workspace: &Path) -> std::path::PathBuf {
    workspace.join(".spacron").join("phone-push.json")
}

fn valid(token: &str) -> bool {
    (token.starts_with("ExponentPushToken[") || token.starts_with("ExpoPushToken[")) && token.ends_with(']') && token.len() < 200
}

/// `box_phone_register`: remember a phone's push token (idempotent, capped).
pub(crate) fn register(args: Value, workspace: &Path) -> Result<Value, String> {
    let token = args.get("token").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if !valid(&token) {
        return Err("That is not an Expo push token.".into());
    }
    let mut reg: Registry = read_json(&path(workspace));
    reg.tokens.retain(|t| t != &token);
    reg.tokens.push(token);
    if reg.tokens.len() > MAX_TOKENS {
        let extra = reg.tokens.len() - MAX_TOKENS;
        reg.tokens.drain(..extra);
    }
    write_json(&path(workspace), &reg)?;
    Ok(json!({ "ok": true, "phones": reg.tokens.len() }))
}

/// `box_phone_unregister`: forget a token (a phone was unpaired).
pub(crate) fn unregister(args: Value, workspace: &Path) -> Result<Value, String> {
    let token = args.get("token").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let mut reg: Registry = read_json(&path(workspace));
    reg.tokens.retain(|t| t != &token);
    write_json(&path(workspace), &reg)?;
    Ok(json!({ "ok": true, "phones": reg.tokens.len() }))
}

/// The push for a status, or None when the status is not worth an alert.
pub(crate) fn message(agent: &str, status: &str, summary: Option<&str>) -> Option<(String, String)> {
    let title = match status {
        "done" => format!("{agent} finished"),
        "needs_input" => format!("{agent} needs you"),
        "failed" => format!("{agent} failed"),
        _ => return None,
    };
    let body: String = summary.unwrap_or("").chars().take(180).collect();
    Some((title, body))
}

pub(crate) fn payload(tokens: &[String], title: &str, body: &str) -> Value {
    Value::Array(
        tokens
            .iter()
            .map(|t| json!({ "to": t, "title": title, "body": body, "sound": "default", "data": { "source": "box" } }))
            .collect(),
    )
}

/// Fire-and-forget push to every registered phone. Never blocks the report.
pub(crate) fn notify(workspace: &Path, agent: &str, status: &str, summary: Option<&str>) {
    let Some((title, body)) = message(agent, status, summary) else { return };
    let reg: Registry = read_json(&path(workspace));
    if reg.tokens.is_empty() {
        return;
    }
    let body = payload(&reg.tokens, &title, &body);
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(async move {
            let _ = reqwest::Client::new().post(EXPO_PUSH_URL).json(&body).send().await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_final_states_alert() {
        assert!(message("codex-1", "working", None).is_none());
        assert_eq!(message("codex-1", "done", Some("ok")).unwrap().0, "codex-1 finished");
        assert_eq!(message("a", "needs_input", None).unwrap().0, "a needs you");
        assert_eq!(message("a", "failed", None).unwrap().0, "a failed");
    }

    #[test]
    fn register_validates_dedupes_and_unregisters() {
        let dir = std::env::temp_dir().join(format!("spacron-pp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(register(json!({ "token": "nope" }), &dir).is_err());
        let t = "ExponentPushToken[abc]";
        register(json!({ "token": t }), &dir).unwrap();
        assert_eq!(register(json!({ "token": t }), &dir).unwrap()["phones"], 1);
        assert_eq!(unregister(json!({ "token": t }), &dir).unwrap()["phones"], 0);
        assert_eq!(payload(&[t.into()], "x", "y")[0]["to"], t);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
