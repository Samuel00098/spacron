//! Native in-app Chromium browser tools exposed directly inside `spacron-mcp`
//! when running under Electron (`spacron-daemon`).
//!
//! Replaces the external `spacron-playwright` stdio MCP server: every coding
//! agent (Claude Code, Codex, Gemini, OpenCode, etc.) and the orchestrator chat
//! drive Spacron's embedded `WebContentsView` tabs via in-process CDP
//! (`webContents.debugger`), with per-agent tab isolation and zero external
//! browser windows or `--remote-debugging-port`.

use crate::rpc::HostHandle;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};

/// Controlled by Settings → Agents → Browser ("In-app browser"). On by default
/// so structured chat and coding agents can drive the in-app Chromium browser
/// without extra setup; toggling it off hides all `browser_*` tools and pings
/// `notifications/tools/list_changed`.
static BROWSER_CONTROL_ENABLED: AtomicBool = AtomicBool::new(true);

pub fn is_enabled() -> bool {
    BROWSER_CONTROL_ENABLED.load(Ordering::Relaxed)
}

pub fn set_enabled(enabled: bool) {
    BROWSER_CONTROL_ENABLED.store(enabled, Ordering::Relaxed);
}

pub const CDP_BROWSER_TOOLS: &[&str] = &[
    "browser_navigate",
    "browser_navigate_back",
    "browser_snapshot",
    "browser_find",
    "browser_take_screenshot",
    "browser_click",
    "browser_hover",
    "browser_type",
    "browser_fill_form",
    "browser_select_option",
    "browser_press_key",
    "browser_drag",
    "browser_handle_dialog",
    "browser_wait_for",
    "browser_resize",
    "browser_evaluate",
    "browser_console_messages",
    "browser_network_requests",
    "browser_network_request",
    "browser_tabs",
    "browser_close",
];

pub(super) fn handles(name: &str) -> bool {
    CDP_BROWSER_TOOLS.contains(&name)
}

fn check_url(url: &str) -> Result<(), String> {
    let lower = url.trim().to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") || lower == "about:blank" {
        return Ok(());
    }
    Err("Only http:// and https:// URLs are allowed in the in-app browser.".into())
}

pub(super) fn tools() -> Vec<Value> {
    vec![
        json!({
            "name": "browser_navigate",
            "description": "Navigate Spacron's in-app Chromium browser to a URL and return an accessibility snapshot. Use it to open a site. To search a site that is open (YouTube, Google, a shop), type in the search box on its page with browser_type and submit instead of opening a results URL.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Full http:// or https:// URL to open." }
                },
                "required": ["url"]
            }
        }),
        json!({
            "name": "browser_navigate_back",
            "description": "Go back to the previous page in the in-app browser history.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "browser_snapshot",
            "description": "Capture an accessibility snapshot of the current in-app browser page with [ref=eN] element handles.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "depth": { "type": "integer", "description": "Optional max accessibility tree depth." }
                }
            }
        }),
        json!({
            "name": "browser_find",
            "description": "Search the current page accessibility snapshot by text or regular expression.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": { "type": "string", "description": "Case-insensitive text to find." },
                    "regex": { "type": "string", "description": "Regex pattern to match." }
                }
            }
        }),
        json!({
            "name": "browser_take_screenshot",
            "description": "Capture a screenshot of your browser tab, or use scope preview to capture the selected project Preview tab without switching to it.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "scope": { "type": "string", "enum": ["agent", "preview"] },
                    "fullPage": { "type": "boolean" },
                    "type": { "type": "string", "enum": ["png", "jpeg"] }
                }
            }
        }),
        json!({
            "name": "browser_click",
            "description": "Click an element by snapshot ref (e.g. 'e12') or CSS selector.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "Snapshot ref (e.g. e12) or CSS selector." },
                    "element": { "type": "string", "description": "Human-readable element description." },
                    "button": { "type": "string", "enum": ["left", "right", "middle"] },
                    "doubleClick": { "type": "boolean" }
                },
                "required": ["target"]
            }
        }),
        json!({
            "name": "browser_hover",
            "description": "Hover over an element by snapshot ref or CSS selector.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string" },
                    "element": { "type": "string" }
                },
                "required": ["target"]
            }
        }),
        json!({
            "name": "browser_type",
            "description": "Type text into an editable element by snapshot ref or CSS selector. For a search box, set submit to press Enter; what a search box already holds is replaced.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string" },
                    "text": { "type": "string" },
                    "clear": { "type": "boolean", "description": "Empty the field first." },
                    "submit": { "type": "boolean", "description": "Press Enter afterwards." },
                    "slowly": { "type": "boolean" }
                },
                "required": ["target", "text"]
            }
        }),
        json!({
            "name": "browser_fill_form",
            "description": "Fill multiple form fields in one call.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "fields": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "target": { "type": "string" },
                                "name": { "type": "string" },
                                "type": { "type": "string", "enum": ["textbox", "checkbox", "radio", "combobox", "slider"] },
                                "value": { "type": "string" }
                            },
                            "required": ["target", "type", "value"]
                        }
                    }
                },
                "required": ["fields"]
            }
        }),
        json!({
            "name": "browser_select_option",
            "description": "Select option(s) in a dropdown element.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string" },
                    "values": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["target", "values"]
            }
        }),
        json!({
            "name": "browser_press_key",
            "description": "Press a keyboard key (e.g. Enter, Escape, Tab, ArrowDown).",
            "inputSchema": {
                "type": "object",
                "properties": { "key": { "type": "string" } },
                "required": ["key"]
            }
        }),
        json!({
            "name": "browser_drag",
            "description": "Drag from one element to another.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "startTarget": { "type": "string" },
                    "endTarget": { "type": "string" }
                },
                "required": ["startTarget", "endTarget"]
            }
        }),
        json!({
            "name": "browser_handle_dialog",
            "description": "Accept or dismiss a JavaScript alert/confirm/prompt dialog.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "accept": { "type": "boolean" },
                    "promptText": { "type": "string" }
                },
                "required": ["accept"]
            }
        }),
        json!({
            "name": "browser_wait_for",
            "description": "Wait for text to appear, disappear, or for a number of seconds.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": { "type": "string" },
                    "textGone": { "type": "string" },
                    "time": { "type": "number" }
                }
            }
        }),
        json!({
            "name": "browser_resize",
            "description": "Resize the in-app browser viewport.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "width": { "type": "number" },
                    "height": { "type": "number" }
                },
                "required": ["width", "height"]
            }
        }),
        json!({
            "name": "browser_evaluate",
            "description": "Evaluate a JavaScript function expression in the page or on a specific element.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "function": { "type": "string" },
                    "target": { "type": "string" }
                },
                "required": ["function"]
            }
        }),
        json!({
            "name": "browser_console_messages",
            "description": "Read console messages from the in-app browser tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "level": { "type": "string", "enum": ["error", "warning", "info", "debug"] }
                }
            }
        }),
        json!({
            "name": "browser_network_requests",
            "description": "List recent network requests made by the in-app browser tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "static": { "type": "boolean" },
                    "filter": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "browser_network_request",
            "description": "Inspect headers and body of a specific network request by 1-based index.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "index": { "type": "integer" },
                    "part": { "type": "string", "enum": ["request-headers", "request-body", "response-headers", "response-body"] }
                },
                "required": ["index"]
            }
        }),
        json!({
            "name": "browser_tabs",
            "description": "List, open, select, or close tabs in Spacron's in-app Chromium browser.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "new", "select", "close"] },
                    "index": { "type": "integer" },
                    "url": { "type": "string" }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "browser_close",
            "description": "Release agent control of the current in-app browser tab.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
    ]
}

#[derive(Clone, Debug, Default)]
pub(super) struct BrowserCallOptions {
    pub agent_id: String,
    pub agent_name: String,
    pub hidden: bool,
    pub partition: Option<String>,
    pub force_new_tab: bool,
}

pub(super) async fn run(
    name: &str,
    mut args: Value,
    opts: BrowserCallOptions,
    host: &HostHandle,
) -> Result<Value, String> {
    if name == "browser_navigate" {
        check_url(args.get("url").and_then(Value::as_str).unwrap_or(""))?;
    }
    if name == "browser_tabs" {
        if let Some(url) = args.get("url").and_then(Value::as_str) {
            check_url(url)?;
        }
    }
    if let Some(obj) = args.as_object_mut() {
        obj.remove("filename");
    }

    let mut payload = json!({
        "tool": name,
        "args": args,
        "agentId": opts.agent_id,
        "agentName": opts.agent_name,
    });
    if opts.hidden {
        payload["hidden"] = json!(true);
    }
    if let Some(partition) = opts.partition {
        payload["partition"] = json!(partition);
    }
    if opts.force_new_tab {
        payload["forceNewTab"] = json!(true);
    }

    host.call_shell("browser.agentCallTool", payload).await
}
