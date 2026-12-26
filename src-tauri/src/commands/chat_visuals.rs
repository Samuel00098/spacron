//! Inline interactive visuals in the terminal chat view (Orca's model, see
//! `.spacron/memory/orca-chat-view.md`).
//!
//! An agent writes one self-contained HTML page into its chat's visuals folder
//! (`$SPACRON_CHAT_VISUALS_DIR`) and puts `::spacron-visual{file="x.html"}` on
//! a line of its reply. The chat shows that page inline, live and interactive.
//!
//! Why a local server instead of an `iframe srcdoc`: a srcdoc document inherits
//! the app's CSP (`script-src 'self'`), so the page's own scripts could never
//! run. Served from `http://127.0.0.1:<port>` (which the app CSP allows as a
//! frame) the page gets its own origin and its own, stricter policy below, and
//! the iframe is sandboxed without `allow-same-origin` on top.

use axum::extract::Path as AxumPath;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::OnceLock;

/// Largest visual page served, as in Orca.
pub(crate) const MAX_VISUAL_BYTES: u64 = 512 * 1024;

/// Scripts, styles and fonts may load only from these (Orca's allowlist).
/// `connect-src 'none'`: a visual cannot call out; data must be inline.
pub(crate) const CSP: &str = "default-src 'none'; \
script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://esm.sh; \
style-src 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://esm.sh https://fonts.googleapis.com; \
font-src data: https://fonts.gstatic.com https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com; \
img-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src blob:; \
form-action 'none'; base-uri 'none'";

struct Server {
    port: u16,
    secret: String,
}

static SERVER: OnceLock<Server> = OnceLock::new();

pub(crate) fn visuals_root() -> PathBuf {
    dirs::data_local_dir()
        .or_else(dirs::config_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("spacron")
        .join("chat-visuals")
}

/// `[A-Za-z0-9-]{1,64}`: a chat key, one folder under the visuals root.
fn is_safe_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// One bare `.html` file name (Orca's rule): no directories, traversal, or Windows device names.
pub fn is_safe_visual_file(name: &str) -> bool {
    if name.is_empty() || name.len() > 128 || name.contains("..") || !name.ends_with(".html") {
        return false;
    }
    let mut chars = name.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_alphanumeric()) {
        return false;
    }
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
        return false;
    }
    let base = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    let device = matches!(base.as_str(), "con" | "prn" | "aux" | "nul")
        || ((base.starts_with("com") || base.starts_with("lpt")) && base.len() == 4 && base.as_bytes()[3].is_ascii_digit());
    !device
}

/// Added to every page, ahead of its own markup: base styles, the app theme
/// (initially in the URL fragment, with live updates over the bridge), and a height
/// report so the chat can size the frame to the content.
const SHELL_HEAD: &str = r#"<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html{color-scheme:light dark}
html,body{margin:0;background:var(--background,light-dark(#efefef,#101010));color:var(--foreground,light-dark(#171717,#e5e7eb))}
/* Keep scrolling inside the visual and match the quiet chat scrollbar. */
:where(html,body,body *){
  scrollbar-width:thin;
  scrollbar-color:color-mix(in srgb,var(--foreground,light-dark(#171717,#f4f4f5)) 22%,transparent) transparent;
}
::-webkit-scrollbar{width:6px;height:6px;background:transparent}
::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--foreground,light-dark(#171717,#f4f4f5)) 22%,transparent);border-radius:999px}
/* The browser never chains a scroll out of a visual. Inline in the chat, the wheel
   script below decides instead: a gesture that started on a scrollable part of the
   visual stops at its edge, and the next one moves the chat. Native chaining let one
   fast flick finish the visual and then shoot the chat along mid-gesture. */
html,body,body *{overscroll-behavior:none!important}
body{font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;line-height:1.55;padding:16px}
html[data-spacron-layout=inline] body{padding:16px;overflow-wrap:break-word;display:flow-root}
:where(img,svg,canvas,video){max-width:100%}
@media(max-width:480px){html[data-spacron-layout=inline] body{padding:12px}:where(button,select){min-height:44px}}
button,input,select,textarea{box-sizing:border-box;max-width:100%;font:inherit;color:var(--foreground,light-dark(#171717,#e5e7eb));accent-color:var(--accent,light-dark(#5345c7,#a49aff));background:var(--card,light-dark(#f8f8f8,#191919));border:1px solid var(--border,light-dark(#d2d2d2,#3a3a3a));border-radius:var(--radius,10px)}
button,select{padding:.4em .7em}
button{cursor:pointer}
:where(button:hover:not(:disabled)){background:var(--muted,light-dark(#e4e4e7,#29292d))}
button:disabled{cursor:default;opacity:.55}
:where(button,input,textarea,select,a):focus-visible{outline:2px solid var(--ring,light-dark(#5345c7,#a49aff));outline-offset:2px}
input::placeholder,textarea::placeholder{color:var(--muted-foreground,light-dark(#495467,#b0bac9))}
a{color:var(--accent,light-dark(#5345c7,#a49aff))}
[data-spacron="grid"]{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr));gap:10px}
[data-spacron="step"]{padding:14px;border:1px solid var(--border,#7776);border-radius:12px;text-align:center;min-width:0}
[data-spacron="chips"]{display:flex;flex-wrap:wrap;gap:8px}
[data-spacron="chips"]>*{padding:6px 10px;border-radius:8px;background:var(--muted,#8882);max-width:100%}
[data-spacron="checklist"] label{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer}
[data-spacron="checklist"] input{flex:none;accent-color:var(--success,#15975b);width:20px;height:20px}
[data-spacron="checklist"] label:has(input:checked){text-decoration:line-through;color:var(--muted-foreground,#888)}
[data-spacron="checklist"] progress{width:100%;height:12px;accent-color:var(--success,#15975b)}
</style>
<script>(function(){
var params=new URLSearchParams(location.search);
var channel=params.get('c')||'';
  const controls = () => Array.from(document.querySelectorAll('input[type=checkbox],input[type=radio],input[type=range],select:not([multiple])')).slice(0,128);
  const read = el => el.type==='range' ? el.valueAsNumber : el.tagName==='SELECT' ? el.selectedIndex : el.checked;
  let restoring=false;
  addEventListener('message', e => {
    if(!channel || e.source!==parent || e.data?.spacronVisual!==channel || !Array.isArray(e.data?.restore)) return;
    restoring=true;
    controls().forEach((el,i)=>{
      const v=e.data.restore[i];
      if(typeof read(el)!==typeof v || read(el)===v) return;
      if(el.type==='range') el.valueAsNumber=v;
      else if(el.tagName==='SELECT') el.selectedIndex=v;
      else el.checked=v;
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
    });
    restoring=false;
  });
  document.addEventListener('change', e=>{
    if(channel && !restoring && e.isTrusted && controls().includes(e.target))
      parent.postMessage({spacronVisual:channel,controls:controls().map(read)},'*');
  },true);

if(params.get('layout')==='inline')document.documentElement.dataset.spacronLayout='inline';
var currentTheme={}, lastTheme='';
function applyTheme(t){
  if(!t||typeof t!=='object')return;
  var next=JSON.stringify(t);if(next===lastTheme)return;lastTheme=next;
  var r=document.documentElement;
  Object.keys(t).forEach(function(k){if(/^--[a-z0-9-]+$/.test(k)&&typeof t[k]==='string')r.style.setProperty(k,t[k].replace(/[;{}<>]/g,''))});
  var scheme=t['color-scheme'];
  if(scheme==='light'||scheme==='dark'){r.style.colorScheme=scheme;r.dataset.theme=scheme}
  currentTheme=t;
  window.dispatchEvent(new CustomEvent('spacron:theme',{detail:t}));
}
function applyFragment(){try{applyTheme(JSON.parse(decodeURIComponent(location.hash.slice(1)||'%7B%7D')))}catch(e){}}
var botList=[];
function findBot(q){q=String(q==null?'':q).trim().toLowerCase();if(!q)return null;for(var i=0;i<botList.length;i++){var b=botList[i];if(b.id.toLowerCase()===q||b.name.toLowerCase()===q)return b}return null}
var avatarList=[];
function findAvatar(q){q=String(q==null?'':q).trim().toLowerCase();for(var i=0;i<avatarList.length;i++){if(avatarList[i].id===q||avatarList[i].label.toLowerCase()===q)return avatarList[i]}return null}
function fillBotIcons(){var els=document.querySelectorAll('img[data-spacron-bot-icon]');for(var i=0;i<els.length;i++){var b=findBot(els[i].getAttribute('data-spacron-bot-icon'));if(b&&els[i].getAttribute('src')!==b.icon)els[i].setAttribute('src',b.icon)}
els=document.querySelectorAll('img[data-spacron-avatar]');for(i=0;i<els.length;i++){var a=findAvatar(els[i].getAttribute('data-spacron-avatar'));if(a&&els[i].getAttribute('src')!==a.icon)els[i].setAttribute('src',a.icon)}}
function cleanIcons(list,named){return Array.isArray(list)?list.filter(function(b){return b&&typeof b.id==='string'&&typeof b[named]==='string'&&typeof b.icon==='string'&&b.icon.indexOf('data:image/')===0}):[]}
function applyAvatars(list){avatarList=cleanIcons(list,'label').map(function(a){return{id:a.id,label:a.label,icon:a.icon}});fillBotIcons();window.dispatchEvent(new CustomEvent('spacron:avatars',{detail:avatarList.slice()}))}
function applyBots(list){if(!Array.isArray(list))return;botList=list.filter(function(b){return b&&typeof b.id==='string'&&typeof b.name==='string'&&typeof b.icon==='string'&&b.icon.indexOf('data:image/')===0}).map(function(b){return{id:b.id,name:b.name,icon:b.icon}});fillBotIcons();window.dispatchEvent(new CustomEvent('spacron:bots',{detail:botList.slice()}))}
function go(target){parent.postMessage({spacronVisual:channel,action:'open',target:target},'*')}
window.spacron={get theme(){return Object.assign({},currentTheme)},compose:function(t){parent.postMessage({spacronVisual:channel,action:'compose',text:String(t==null?'':t).slice(0,4000)},'*')},
openFile:function(p,l){parent.postMessage({spacronVisual:channel,action:'open-file',path:String(p==null?'':p).slice(0,2000),line:typeof l==='number'&&isFinite(l)?Math.floor(l):undefined},'*')},
get bots(){return botList.slice()},get avatars(){return avatarList.slice()},avatar:function(q){var a=findAvatar(q);return a?Object.assign({},a):null},
sendToBot:function(q,t){var b=findBot(q);parent.postMessage({spacronVisual:channel,action:'send-to-bot',bot:b?b.id:String(q==null?'':q).slice(0,200),text:String(t==null?'':t).slice(0,4000)},'*')},bot:function(q){var b=findBot(q);return b?Object.assign({},b):null},
openBot:function(q){var b=findBot(q);go({kind:'bot',id:b?b.id:String(q==null?'':q).slice(0,200)})},
openBots:function(){go({kind:'bots'})},newBot:function(){go({kind:'new-bot'})}};
if(window.MutationObserver)new MutationObserver(fillBotIcons).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['data-spacron-bot-icon']});
applyFragment();window.addEventListener('hashchange',applyFragment);
window.addEventListener('message',function(e){var d=e.data;if(!(channel&&e.source===parent&&d&&d.spacronVisual===channel))return;if(d.action==='theme'){if(d.layout==='inline'||d.layout==='expanded'){document.documentElement.dataset.spacronLayout=d.layout;report()}applyTheme(d.theme)}else if(d.action==='bots'){applyAvatars(d.avatars);applyBots(d.bots)}});
window.addEventListener('keydown',function(e){if(channel&&e.key==='Escape'&&!e.defaultPrevented)parent.postMessage({spacronVisual:channel,action:'escape'},'*')});
/* Inline: a wheel the page cannot use goes to the chat itself. Letting the browser chain it
   from the frame is what made a fast flick stall and jump at the page's edge. */
function usable(t,dy){for(var el=t&&t.nodeType===1?t:document.body;el;el=el.parentElement){var root=el===document.documentElement||el===document.body;var sc=root?document.scrollingElement:el;if(!sc)continue;if(!root){var o=getComputedStyle(el).overflowY;if(o!=='auto'&&o!=='scroll')continue}if(sc.scrollHeight<=sc.clientHeight+1)continue;if(dy<0?sc.scrollTop>0:sc.scrollTop+sc.clientHeight<sc.scrollHeight-1)return true}return false}
/* Latched per gesture, like a native scroller (a pause of 250 ms ends one). A gesture that starts
   where the page can scroll stays on the page and stops at its edge instead of spilling into the
   chat mid-flick; the next gesture then moves the chat. One that starts where the page cannot
   scroll goes to the chat for its whole length, and the chat glides it (see ChatVisual). */
var latch=null,latchAt=0;
if(channel)window.addEventListener('wheel',function(e){if(document.documentElement.dataset.spacronLayout!=='inline'||e.ctrlKey||e.defaultPrevented||Math.abs(e.deltaY)<Math.abs(e.deltaX))return;var dy=e.deltaMode===1?e.deltaY*16:e.deltaMode===2?e.deltaY*innerHeight:e.deltaY;if(!dy)return;var now=Date.now();if(!latch||now-latchAt>250)latch=usable(e.target,dy)?'page':'chat';latchAt=now;if(latch==='page'){if(!usable(e.target,dy))e.preventDefault();return}e.preventDefault();parent.postMessage({spacronVisual:channel,action:'wheel',dy:dy},'*')},{passive:false});
var last=0;function report(){var b=document.body;if(!b)return;var h=Math.ceil(b.getBoundingClientRect().height+parseFloat(getComputedStyle(b).marginTop||0)+parseFloat(getComputedStyle(b).marginBottom||0));if(Math.abs(h-last)>1){last=h;parent.postMessage({spacronVisual:channel,height:h},'*')}}
var ro=new ResizeObserver(report);ro.observe(document.documentElement);document.addEventListener('DOMContentLoaded',function(){ro.observe(document.body,{box:'border-box'});report()});window.addEventListener('load',report);setInterval(report,1000);
})();</script>"#;

const CONTRAST_SCRIPT: &str = include_str!("chat_visual_contrast.js");

/// Put the shell right after `<head>` (or first, for a fragment) so it applies before the page's own markup.
pub(crate) fn wrap_page(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    if let Some(head) = lower.find("<head") {
        if let Some(close) = lower[head..].find('>') {
            let at = head + close + 1;
            return format!("{}{SHELL_HEAD}<script>{CONTRAST_SCRIPT}</script>{}", &html[..at], &html[at..]);
        }
    }
    format!("<!doctype html><html><head>{SHELL_HEAD}<script>{CONTRAST_SCRIPT}</script></head><body>{html}</body></html>")
}

async fn serve_visual(AxumPath((secret, key, file)): AxumPath<(String, String, String)>) -> Response {
    let Some(server) = SERVER.get() else { return StatusCode::SERVICE_UNAVAILABLE.into_response() };
    if secret != server.secret || !is_safe_key(&key) || !is_safe_visual_file(&file) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let path = visuals_root().join(&key).join(&file);
    let Ok(meta) = tokio::fs::metadata(&path).await else { return StatusCode::NOT_FOUND.into_response() };
    if !meta.is_file() || meta.len() > MAX_VISUAL_BYTES {
        return (StatusCode::PAYLOAD_TOO_LARGE, "Visual too large (512 KB max)").into_response();
    }
    let Ok(html) = tokio::fs::read_to_string(&path).await else { return StatusCode::NOT_FOUND.into_response() };
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(CSP));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    (headers, wrap_page(&html)).into_response()
}

async fn ensure_server() -> Result<&'static Server, String> {
    if let Some(server) = SERVER.get() {
        return Ok(server);
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let secret = uuid::Uuid::new_v4().simple().to_string();
    if SERVER.set(Server { port, secret }).is_err() {
        // Another call won the race; its server is the one in use.
        return SERVER.get().ok_or_else(|| "visuals server unavailable".to_string());
    }
    let app = Router::new().route("/v/{secret}/{key}/{file}", get(serve_visual));
    crate::rpc::runtime::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    SERVER.get().ok_or_else(|| "visuals server unavailable".to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatVisualsSpot {
    /// Stable folder key under the visuals root.
    pub key: String,
    /// The folder the agent writes pages into (`$SPACRON_CHAT_VISUALS_DIR`).
    pub dir: String,
    /// The URL prefix a page in that folder is served under.
    pub base_url: String,
}

/// Make (or reuse) the visuals folder for one chat and return where its pages are served.
#[spacron_rpc_macro::spacron_command]
pub async fn chat_visuals_prepare(key: String) -> Result<ChatVisualsSpot, String> {
    if !is_safe_key(&key) {
        return Err("Invalid chat key".into());
    }
    let server = ensure_server().await?;
    let dir = visuals_root().join(&key);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    Ok(ChatVisualsSpot {
        base_url: format!("http://127.0.0.1:{}/v/{}/{}/", server.port, server.secret, key),
        key,
        dir: dir.to_string_lossy().to_string(),
    })
}

/// Put one page into a chat's folder, for chats whose agent runs somewhere the
/// page cannot be written directly (a bot's reply is fetched from its home, which
/// may be on a box). Same name rules and size cap as a page the agent writes.
#[spacron_rpc_macro::spacron_command]
pub async fn chat_visuals_write(key: String, file: String, content: String) -> Result<(), String> {
    if !is_safe_key(&key) || !is_safe_visual_file(&file) {
        return Err("Invalid visual".into());
    }
    if content.len() as u64 > MAX_VISUAL_BYTES {
        return Err("Visual too large".into());
    }
    let dir = visuals_root().join(&key);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    tokio::fs::write(dir.join(&file), content).await.map_err(|e| e.to_string())
}

/// Image types a chat can keep, as (mime type, file extension).
const IMAGE_TYPES: [(&str, &str); 7] = [
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
    ("image/bmp", "bmp"),
    ("image/svg+xml", "svg"),
    ("image/avif", "avif"),
];

/// Largest image kept with a chat, as in `chat_image_preview`.
const MAX_IMAGE_BYTES: u64 = 15 * 1024 * 1024;

/// The mime type of a name `chat_image_save` made (`img-<32 hex>.<ext>`), or None for any other name.
fn saved_image_mime(name: &str) -> Option<&'static str> {
    let (hash, ext) = name.strip_prefix("img-")?.split_once('.')?;
    if hash.len() != 32 || !hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    IMAGE_TYPES.iter().find(|(_, known)| *known == ext).map(|(mime, _)| *mime)
}

/// Keep an image sent in a chat in that chat's folder, so it is still there after
/// a restart. The name comes from the content: the same image is stored once.
#[spacron_rpc_macro::spacron_command]
pub async fn chat_image_save(key: String, data_url: String) -> Result<String, String> {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    if !is_safe_key(&key) {
        return Err("Invalid chat key".into());
    }
    let (mime, data) = data_url
        .strip_prefix("data:")
        .and_then(|rest| rest.split_once(";base64,"))
        .ok_or("Not an image")?;
    let mime = mime.to_ascii_lowercase();
    let (_, ext) = IMAGE_TYPES.iter().find(|(known, _)| *known == mime).ok_or("Not an image")?;
    if data.len() as u64 > MAX_IMAGE_BYTES / 3 * 4 + 4 {
        return Err("Image too large to keep".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|e| e.to_string())?;
    let hash: String = Sha256::digest(&bytes).iter().take(16).map(|b| format!("{b:02x}")).collect();
    let file = format!("img-{hash}.{ext}");
    let dir = visuals_root().join(&key);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let path = dir.join(&file);
    if tokio::fs::symlink_metadata(&path).await.is_ok_and(|meta| meta.is_file() && meta.len() == bytes.len() as u64) {
        return Ok(file);
    }
    // Written aside first, so a crash never leaves half an image under the final name.
    let part = dir.join(format!("{}.part", uuid::Uuid::new_v4().simple()));
    let written = match tokio::fs::write(&part, &bytes).await {
        Ok(()) => tokio::fs::rename(&part, &path).await,
        Err(e) => Err(e),
    };
    if let Err(e) = written {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(e.to_string());
    }
    Ok(file)
}

/// An image `chat_image_save` kept, as a `data:` URL.
#[spacron_rpc_macro::spacron_command]
pub async fn chat_image_load(key: String, file: String) -> Result<String, String> {
    use base64::Engine;
    let mime = saved_image_mime(&file).filter(|_| is_safe_key(&key)).ok_or("Invalid image")?;
    let dir = visuals_root().join(key);
    let path = dir.join(file);
    for entry in [&dir, &path] {
        let meta = tokio::fs::symlink_metadata(entry).await.map_err(|e| e.to_string())?;
        if meta.is_symlink() || (entry == &path && (!meta.is_file() || meta.len() > MAX_IMAGE_BYTES)) {
            return Err("Invalid image".into());
        }
    }
    let bytes = tokio::fs::read(path).await.map_err(|e| e.to_string())?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_bare_html_names() {
        assert!(is_safe_visual_file("latency-by-region-7c1e.html"));
        assert!(is_safe_visual_file("chart_1.v2.html"));
        assert!(!is_safe_visual_file("../secret.html"));
        assert!(!is_safe_visual_file("dir/chart.html"));
        assert!(!is_safe_visual_file("C:chart.html"));
        assert!(!is_safe_visual_file(".hidden.html"));
        assert!(!is_safe_visual_file("chart.js"));
        assert!(!is_safe_visual_file("con.html"));
        assert!(!is_safe_visual_file("COM1.html"));
    }

    #[test]
    fn keys_are_single_safe_segments() {
        assert!(is_safe_key("3f2c-91aa"));
        assert!(!is_safe_key("../x"));
        assert!(!is_safe_key(""));
    }

    #[tokio::test]
    async fn serves_a_page_with_its_policy_and_refuses_others() {
        let key = format!("test-{}", uuid::Uuid::new_v4().simple());
        let spot = chat_visuals_prepare(key.clone()).await.expect("prepare");
        std::fs::write(PathBuf::from(&spot.dir).join("chart.html"), "<div id=x>hello</div>").unwrap();

        let page = reqwest::get(format!("{}chart.html?c=abc", spot.base_url)).await.unwrap();
        assert_eq!(page.status(), 200);
        let csp = page.headers().get("content-security-policy").unwrap().to_str().unwrap().to_string();
        assert!(csp.contains("connect-src 'none'"));
        assert!(csp.contains("form-action 'none'"));
        let body = page.text().await.unwrap();
        assert!(body.contains("<div id=x>hello</div>") && body.contains("spacronVisual"));
        assert!(body.contains("data-spacron-readable-ink"));

        let missing = reqwest::get(format!("{}nope.html", spot.base_url)).await.unwrap();
        assert_eq!(missing.status(), 404);
        let wrong_secret = spot.base_url.replace("/v/", "/v/x");
        assert_eq!(reqwest::get(format!("{wrong_secret}chart.html")).await.unwrap().status(), 404);
        assert_eq!(spot.key, key);
        let _ = std::fs::remove_dir_all(&spot.dir);
    }

    #[test]
    fn visuals_root_lives_in_permanent_app_data() {
        let root = visuals_root();
        assert!(root.ends_with(PathBuf::from("spacron").join("chat-visuals")));
        if dirs::data_local_dir().is_some() || dirs::config_dir().is_some() {
            assert!(!root.starts_with(std::env::temp_dir()), "visuals_root should not live in temp: {root:?}");
        }
    }

    #[tokio::test]
    async fn deletes_folder_and_is_idempotent() {
        let key = format!("test-del-{}", uuid::Uuid::new_v4().simple());
        // Use chat_visuals_write rather than chat_visuals_prepare so this test
        // does not bind the process-wide SERVER OnceLock to a short-lived test runtime.
        chat_visuals_write(key.clone(), "chart.html".into(), "<p>bye</p>".into())
            .await
            .expect("write");
        let dir = visuals_root().join(&key);
        assert!(dir.exists());

        chat_visuals_delete(key.clone()).await.expect("delete");
        assert!(!dir.exists());
        // Deleting an already-gone folder succeeds quietly.
        chat_visuals_delete(key).await.expect("idempotent delete");
        assert!(chat_visuals_delete("../escape".into()).await.is_err());
        assert!(chat_visuals_delete(String::new()).await.is_err());
    }

    #[tokio::test]
    async fn keeps_a_chat_image_and_copies_it_to_a_fork() {
        let key = format!("test-img-{}", uuid::Uuid::new_v4().simple());
        let fork = format!("test-imgf-{}", uuid::Uuid::new_v4().simple());
        let url = "data:image/png;base64,aGVsbG8=";
        let file = chat_image_save(key.clone(), url.into()).await.expect("save");
        assert_eq!(chat_image_save(key.clone(), url.into()).await.unwrap(), file, "same image, same file");
        assert_eq!(std::fs::read_dir(visuals_root().join(&key)).unwrap().count(), 1);
        assert_eq!(chat_image_load(key.clone(), file.clone()).await.unwrap(), url);

        chat_visuals_copy(key.clone(), fork.clone()).await.expect("copy");
        chat_visuals_delete(key.clone()).await.expect("delete");
        assert!(chat_image_load(key, file.clone()).await.is_err());
        assert_eq!(chat_image_load(fork.clone(), file).await.unwrap(), url);
        chat_visuals_delete(fork).await.expect("delete fork");
    }

    #[tokio::test]
    async fn refuses_unsafe_or_non_image_files() {
        let png = "data:image/png;base64,aGVsbG8=";
        assert!(chat_image_save("../x".into(), png.into()).await.is_err());
        assert!(chat_image_save("test-refuse".into(), "data:text/html;base64,aGVsbG8=".into()).await.is_err());
        assert!(chat_image_save("test-refuse".into(), "C:/secret.png".into()).await.is_err());
        assert!(!visuals_root().join("test-refuse").exists());
        let hash = "0123456789abcdef0123456789abcdef";
        assert_eq!(saved_image_mime(&format!("img-{hash}.png")), Some("image/png"));
        for name in [format!("img-{hash}.html"), format!("img-{hash}.png/../x"), format!("../img-{hash}.png"), "img-1.png".into(), "chart.html".into()] {
            assert_eq!(saved_image_mime(&name), None, "{name}");
        }
    }

    #[tokio::test]
    async fn copies_only_safe_html_visuals_independently() {
        let from_key = format!("test-src-{}", uuid::Uuid::new_v4().simple());
        let to_key = format!("test-dst-{}", uuid::Uuid::new_v4().simple());
        chat_visuals_write(from_key.clone(), "chart.html".into(), "<p>kept</p>".into())
            .await
            .expect("write src");
        std::fs::write(visuals_root().join(&from_key).join("notes.txt"), "ignored").unwrap();

        chat_visuals_copy(from_key.clone(), to_key.clone()).await.expect("copy");
        assert_eq!(chat_visuals_read(to_key.clone(), "chart.html".into()).await.unwrap(), "<p>kept</p>");
        assert!(!visuals_root().join(&to_key).join("notes.txt").exists());

        // Deleting the source leaves the fork's copy intact.
        chat_visuals_delete(from_key).await.expect("delete src");
        assert_eq!(chat_visuals_read(to_key.clone(), "chart.html".into()).await.unwrap(), "<p>kept</p>");
        chat_visuals_delete(to_key).await.expect("delete dst");

        // Copying from a missing key is a safe no-op and does not create a folder.
        let ghost = format!("test-ghost-{}", uuid::Uuid::new_v4().simple());
        let dst_ghost = format!("test-dst-ghost-{}", uuid::Uuid::new_v4().simple());
        chat_visuals_copy(ghost, dst_ghost.clone()).await.expect("copy missing");
        assert!(!visuals_root().join(&dst_ghost).exists());
    }

    #[test]
    fn shell_goes_inside_head_or_wraps_a_fragment() {
        let page = wrap_page("<html><head><title>x</title></head><body>hi</body></html>");
        assert!(page.find("spacronVisual").unwrap() < page.find("<title>").unwrap());
        let fragment = wrap_page("<div>hi</div>");
        assert!(fragment.starts_with("<!doctype html>") && fragment.contains("<div>hi</div>"));
    }
}

#[spacron_rpc_macro::spacron_command]
pub async fn chat_visuals_read(key: String, file: String) -> Result<String, String> {
    if !is_safe_key(&key) || !is_safe_visual_file(&file) {
        return Err("Invalid visual".into());
    }
    let dir = visuals_root().join(key);
    let path = dir.join(file);
    for entry in [&dir, &path] {
        let meta = tokio::fs::symlink_metadata(entry).await.map_err(|e| e.to_string())?;
        if meta.is_symlink() || (entry == &path && (!meta.is_file() || meta.len() > MAX_VISUAL_BYTES)) {
            return Err("Invalid visual".into());
        }
    }
    tokio::fs::read_to_string(path).await.map_err(|e| e.to_string())
}

/// Remove a chat's saved visuals folder when the chat is deleted or pruned.
/// Idempotent: succeeds if the folder does not exist.
#[spacron_rpc_macro::spacron_command]
pub async fn chat_visuals_delete(key: String) -> Result<(), String> {
    if !is_safe_key(&key) {
        return Err("Invalid chat key".into());
    }
    let root = visuals_root();
    let dir = root.join(&key);
    let meta = match tokio::fs::symlink_metadata(&dir).await {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    if meta.is_symlink() || !meta.is_dir() {
        return Err("Invalid chat key".into());
    }
    let canon_root = tokio::fs::canonicalize(&root).await.map_err(|e| e.to_string())?;
    let canon_dir = tokio::fs::canonicalize(&dir).await.map_err(|e| e.to_string())?;
    if canon_dir.parent() != Some(canon_root.as_path()) {
        return Err("Invalid chat key".into());
    }
    tokio::fs::remove_dir_all(&canon_dir).await.map_err(|e| e.to_string())
}

/// Copy a chat's saved `.html` visuals and images into a new folder (used when forking a
/// chat so historical ones stay intact and independent of the parent).
#[spacron_rpc_macro::spacron_command]
pub async fn chat_visuals_copy(from_key: String, to_key: String) -> Result<(), String> {
    if !is_safe_key(&from_key) || !is_safe_key(&to_key) {
        return Err("Invalid chat key".into());
    }
    if from_key == to_key {
        return Ok(());
    }
    let root = visuals_root();
    let src_dir = root.join(&from_key);
    let meta = match tokio::fs::symlink_metadata(&src_dir).await {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    if meta.is_symlink() || !meta.is_dir() {
        return Ok(());
    }
    let dst_dir = root.join(&to_key);
    let mut entries = tokio::fs::read_dir(&src_dir).await.map_err(|e| e.to_string())?;
    let mut created = false;
    while let Some(entry) = entries.next_entry().await.map_err(|e| e.to_string())? {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else { continue };
        let max_bytes = if is_safe_visual_file(name_str) {
            MAX_VISUAL_BYTES
        } else if saved_image_mime(name_str).is_some() {
            MAX_IMAGE_BYTES
        } else {
            continue;
        };
        let path = entry.path();
        let Ok(file_meta) = tokio::fs::symlink_metadata(&path).await else { continue };
        if file_meta.is_symlink() || !file_meta.is_file() || file_meta.len() > max_bytes {
            continue;
        }
        if !created {
            tokio::fs::create_dir_all(&dst_dir).await.map_err(|e| e.to_string())?;
            created = true;
        }
        let _ = tokio::fs::copy(&path, dst_dir.join(name_str)).await;
    }
    Ok(())
}
