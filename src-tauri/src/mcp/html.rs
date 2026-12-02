//! `html_preview` and `html_render`, after T3 Code's tools of the same names: an
//! agent checks a page in a hidden browser, then shows it in the chat.
//!
//! The preview wraps the page exactly as the chat does and applies the same
//! network policy, so what the agent sees is what the user will get. It drives
//! the Edge or Chrome already on the computer through the Playwright that the
//! browser tools install, so nothing new is downloaded.
//!
//! Showing a page writes it into the chat's visuals folder and hands back the
//! `::spacron-visual` line, which every chat already renders.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;

use crate::commands::chat_visuals;

const DEFAULT_WIDTH: u64 = 728;
const TIMEOUT: Duration = Duration::from_secs(60);

const LAYOUT_GUIDE: &str = "Self-contained page under 512 KB: inline <style>, <script> and data. Libraries only from cdn.jsdelivr.net, unpkg.com, cdnjs.cloudflare.com or esm.sh; the page cannot make network requests. The chat is about 728px wide (about 360px on a phone), so use fluid widths and fixed pixel heights for charts. Let content set the height: no vh units and no height:100% on html or body. The page sits on the chat's own background: give html, body and the outer element no background color, outer card, border, banner title or side padding, even where other instructions set a page background. A box that needs its own background gets 16px padding and var(--radius) corners. Keep it quiet: few borders, no decorative headings. Style only with theme variables, each with a fallback: --background, --foreground, --muted, --muted-foreground, --card, --secondary, --border, --ring, --primary, --accent, --accent-foreground, --destructive, --warning, --success, --info, --code-background, --radius, --font-sans, --font-mono, --chart-1 to --chart-6.";

pub(super) fn handles(name: &str) -> bool {
    matches!(name, "html_preview" | "html_render")
}

pub(super) fn tools() -> [Value; 2] {
    [
        json!({
            "name": "html_preview",
            "description": format!("Check an HTML visual before html_render. Returns a screenshot, the content height and console messages; fix any problems and preview again. {LAYOUT_GUIDE}"),
            "inputSchema": { "type": "object", "properties": {
                "html": { "type": "string", "description": "The whole page." },
                "width": { "type": "integer", "description": "CSS pixels, 240 to 1600. Default 728; about 390 for a phone." },
                "appearance": { "type": "string", "enum": ["dark", "light"], "description": "Default dark." }
            }, "required": ["html"] }
        }),
        json!({
            "name": "html_render",
            "description": format!("Show a finished HTML visual (chart, diagram, mockup, small tool) in the user's Spacron chat. Preview it first with html_preview. It appears by itself above your reply: do not add anything for it or describe the page again. {LAYOUT_GUIDE}"),
            "inputSchema": { "type": "object", "properties": {
                "html": { "type": "string", "description": "The whole page." },
                "title": { "type": "string", "description": "Short title, up to 120 characters." },
                "visuals_dir": { "type": "string", "description": "The value of the SPACRON_CHAT_VISUALS_DIR environment variable in your shell. If it is unset you are not in a chat that can show visuals." }
            }, "required": ["html", "title", "visuals_dir"] }
        }),
    ]
}

fn argument<'a>(args: &'a Value, name: &str) -> Result<&'a str, String> {
    args.get(name)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("`{name}` is required"))
}

/// A page sized to the viewport grows the frame, which grows the viewport.
fn viewport_unit(html: &str) -> Option<String> {
    let re = regex::Regex::new(r"(?i)[:\s(,]\d*\.?\d+(?:vh|dvh|svh|lvh)\b").ok()?;
    let styles = regex::Regex::new(r#"(?is)<style[^>]*>(.*?)</style>|style\s*=\s*"([^"]*)""#).ok()?;
    let found = styles.captures_iter(html).find_map(|block| {
        let css = block.get(1).or_else(|| block.get(2))?.as_str();
        re.find(css).map(|found| found.as_str()[1..].to_string())
    });
    found
}

fn check_page(html: &str) -> Result<(), String> {
    if html.len() as u64 > chat_visuals::MAX_VISUAL_BYTES {
        return Err("The page is over 512 KB. Make it smaller.".into());
    }
    match viewport_unit(html) {
        Some(unit) => Err(format!(
            "The page uses a viewport height unit ({unit}). The frame grows to fit the page, so let content set the height or use pixel heights."
        )),
        None => Ok(()),
    }
}

/// The chat's own folder and nothing else: the caller names it, so it is
/// resolved and checked to sit directly under the visuals root.
fn chat_folder(requested: &str, root: &Path) -> Result<PathBuf, String> {
    let refuse = || "visuals_dir is not a Spacron chat folder. Pass the value of SPACRON_CHAT_VISUALS_DIR exactly.".to_string();
    let folder = std::fs::canonicalize(requested).map_err(|_| refuse())?;
    let root = std::fs::canonicalize(root).map_err(|_| refuse())?;
    (folder.is_dir() && folder.parent() == Some(root.as_path())).then_some(folder).ok_or_else(refuse)
}

fn file_name(title: &str) -> String {
    let slug: String = title
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .chars()
        .take(60)
        .collect();
    let suffix = &uuid::Uuid::new_v4().simple().to_string()[..6];
    // `v-` keeps a title like "con" from becoming a Windows device name.
    format!("v-{}-{suffix}.html", if slug.is_empty() { "visual" } else { &slug })
}

fn render(args: &Value, root: &Path) -> Result<Value, String> {
    let html = argument(args, "html")?;
    check_page(html)?;
    let title: String = argument(args, "title")?
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | '\\' | '{' | '}'))
        .take(120)
        .collect();
    let folder = chat_folder(argument(args, "visuals_dir")?, root)?;
    let file = file_name(&title);
    std::fs::write(folder.join(&file), html).map_err(|e| format!("Could not save the page: {e}"))?;
    Ok(json!({ "content": [{ "type": "text", "text": format!(
        "Shown to the user above your reply; add nothing for it.\n::spacron-visual{{file=\"{file}\" title=\"{title}\"}}"
    ) }] }))
}

/// Loads the page the way the chat serves it and reports what it looks like.
const PREVIEW_SCRIPT: &str = r#"
const { chromium } = require(process.argv[1]);
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', async () => {
  const { html, csp, width, appearance } = JSON.parse(input);
  let browser;
  for (const channel of ['msedge', 'chrome', undefined]) {
    try { browser = await chromium.launch({ headless: true, channel }); break; } catch (e) { /* next */ }
  }
  if (!browser) { process.stderr.write('No Edge or Chrome found to preview with.'); process.exit(2); }
  try {
    const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: appearance, serviceWorkers: 'block' });
    const messages = [];
    const note = (level, text) => { if (messages.length < 20) messages.push({ level, text: String(text).slice(0, 500) }); };
    page.on('console', (m) => note(m.type(), m.text()));
    page.on('pageerror', (e) => note('error', e.message));
    const home = 'http://spacron-page.invalid/page.html';
    const libraries = ['cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'esm.sh', 'fonts.googleapis.com', 'fonts.gstatic.com'];
    // Only the page itself and the library hosts: never this computer or its network.
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.href === home) return route.fulfill({ status: 200, body: html, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp } });
      if (url.protocol === 'https:' && libraries.includes(url.hostname)) return route.continue();
      note('warning', 'Blocked request to ' + url.host);
      return route.abort();
    });
    await page.routeWebSocket('**/*', (socket) => socket.close());
    await page.goto(home, { waitUntil: 'load', timeout: 20000 });
    await page.waitForTimeout(700);
    const contentHeight = await page.evaluate(() => Math.ceil(document.body.getBoundingClientRect().height));
    const height = Math.min(Math.max(contentHeight, 80), 4000);
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    const png = await page.screenshot({ type: 'png' });
    process.stdout.write(JSON.stringify({ contentHeight, messages, png: png.toString('base64') }));
  } catch (e) {
    process.stderr.write(String(e && e.message || e));
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
  }
});
"#;

async fn preview(args: &Value) -> Result<Value, String> {
    let html = argument(args, "html")?;
    check_page(html)?;
    let width = args.get("width").and_then(Value::as_u64).unwrap_or(DEFAULT_WIDTH).clamp(240, 1600);
    let appearance = if args.get("appearance").and_then(Value::as_str) == Some("light") { "light" } else { "dark" };

    // Electron mode: render directly via hidden offscreen BrowserWindow (no Playwright install needed).
    if let Some(host) = crate::rpc::host::daemon_host() {
        let res = host
            .call_shell(
                "browser.renderHtmlOffscreen",
                json!({
                    "html": chat_visuals::wrap_page(html),
                    "width": width,
                    "height": 800,
                }),
            )
            .await?;
        let png = res
            .get("pngBase64")
            .and_then(Value::as_str)
            .ok_or("Electron offscreen renderer returned no image")?;
        let summary = json!({
            "width": res.get("width").and_then(Value::as_u64).unwrap_or(width),
            "contentHeight": res.get("height").and_then(Value::as_u64).unwrap_or(800),
            "consoleMessages": res.get("consoleErrors").cloned().unwrap_or_else(|| json!([])),
        });
        return Ok(json!({ "content": [
            { "type": "text", "text": summary.to_string() },
            { "type": "image", "data": png, "mimeType": "image/png" }
        ] }));
    }

    let (mut command, playwright) = crate::commands::browser_tools::node_with_playwright()?;
    command
        .arg("-e")
        .arg(PREVIEW_SCRIPT)
        .arg(playwright)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|e| format!("Could not start Node.js: {e}"))?;
    let input = json!({ "html": chat_visuals::wrap_page(html), "csp": chat_visuals::CSP, "width": width, "appearance": appearance });
    let mut stdin = child.stdin.take().ok_or("Preview input unavailable")?;
    stdin.write_all(input.to_string().as_bytes()).await.map_err(|e| e.to_string())?;
    drop(stdin);
    let output = tokio::time::timeout(TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| "The preview took too long. Check the page for an endless loop.".to_string())?
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().chars().take(600).collect());
    }
    let report: Value = serde_json::from_slice(&output.stdout).map_err(|e| format!("Unreadable preview result: {e}"))?;
    let png = report.get("png").and_then(Value::as_str).ok_or("The preview returned no picture")?;
    let summary = json!({
        "width": width,
        "contentHeight": report.get("contentHeight"),
        "consoleMessages": report.get("messages"),
    });
    Ok(json!({ "content": [
        { "type": "text", "text": summary.to_string() },
        { "type": "image", "data": png, "mimeType": "image/png" }
    ] }))
}

pub(super) async fn run(name: &str, args: Value) -> Result<Value, String> {
    match name {
        "html_preview" => preview(&args).await,
        _ => render(&args, &chat_visuals::visuals_root()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_sizes_that_follow_the_viewport_but_not_ordinary_text() {
        assert!(check_page("<style>body{height:100vh}</style>").is_err());
        assert!(check_page(r#"<div style="min-height: 50dvh">x</div>"#).is_err());
        assert!(check_page("<style>.a{width:50vw;height:200px}</style><p>The 5vh setting</p>").is_ok());
    }

    #[test]
    fn saves_into_the_chat_folder_and_returns_a_line_the_chat_reads() {
        let root = tempfile::tempdir().unwrap();
        let chat = root.path().join("abc-123");
        std::fs::create_dir(&chat).unwrap();
        let args = json!({ "html": "<p>hi</p>", "title": "Sales \"by\" {month}", "visuals_dir": chat });
        let reply = render(&args, root.path()).unwrap();
        let text = reply["content"][0]["text"].as_str().unwrap();
        let line = text.lines().last().unwrap();
        assert!(line.starts_with("::spacron-visual{file=\"v-sales-by-month-"), "{line}");
        assert!(line.ends_with("title=\"Sales by month\"}"), "{line}");
        let file = line.split('"').nth(1).unwrap();
        assert!(chat_visuals::is_safe_visual_file(file));
        assert_eq!(std::fs::read_to_string(chat.join(file)).unwrap(), "<p>hi</p>");
    }

    #[test]
    fn writes_nowhere_but_a_chat_folder() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let nested = root.path().join("chat").join("deeper");
        std::fs::create_dir_all(&nested).unwrap();
        for dir in [outside.path(), root.path(), nested.as_path()] {
            assert!(chat_folder(dir.to_str().unwrap(), root.path()).is_err(), "{dir:?}");
        }
        let escape = format!("{}/chat/../..", root.path().display());
        assert!(chat_folder(&escape, root.path()).is_err());
    }

    /// Needs Node, the pinned Playwright install and Edge or Chrome.
    #[tokio::test]
    #[ignore]
    async fn previews_a_real_page() {
        let html = "<h1>Hello</h1><div style=\"height:300px\"></div><script>console.log('ran'); fetch('http://127.0.0.1:1/x').catch(()=>console.log('blocked'))</script>";
        let reply = preview(&json!({ "html": html, "width": 500 })).await.unwrap();
        println!("{}", reply["content"][0]["text"]);
        assert!(reply["content"][1]["data"].as_str().unwrap().len() > 500);
    }
}
