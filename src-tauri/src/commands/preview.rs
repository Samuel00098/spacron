use crate::rpc::State;
use crate::state::AppState;

#[spacron_rpc_macro::spacron_command]
pub fn preview_start_proxy(state: State<AppState>) -> Result<u16, String> {
    state.preview_manager.start_proxy()
}

#[spacron_rpc_macro::spacron_command]
pub fn preview_stop_proxy(state: State<AppState>) -> Result<(), String> {
    state.preview_manager.stop_proxy()
}

#[spacron_rpc_macro::spacron_command]
pub fn preview_set_target_port(port: u16, state: State<AppState>) -> Result<(), String> {
    validate_target_port(port)?;
    state.preview_manager.set_target_port(port)
}

#[spacron_rpc_macro::spacron_command]
pub fn preview_start_local_proxy(
    port: u16,
    host: Option<String>,
    state: State<AppState>,
) -> Result<u16, String> {
    validate_target_port(port)?;
    state.preview_manager.start_local_dev_proxy(host, port)
}

/// Update the project root path used by the proxy's local-file serving route.
/// Called by the frontend whenever the active project changes so that
/// `/local-file?path=...` can validate and serve files from the correct root.
#[spacron_rpc_macro::spacron_command]
pub fn preview_set_project_root(path: Option<String>, state: State<AppState>) -> Result<(), String> {
    let root = path.map(std::path::PathBuf::from);
    state.preview_manager.set_project_root(root);
    Ok(())
}

#[spacron_rpc_macro::spacron_command(async)]
pub async fn preview_arena_start(
    path: String,
    state: State<'_, AppState>,
) -> Result<(String, String), String> {
    use crate::commands::file_system::{project_roots, require_in_roots, require_path};
    let file = require_path(&path)?;
    require_in_roots(&file, &project_roots(&state))?;
    crate::preview::start_arena_preview(path).await
}

#[spacron_rpc_macro::spacron_command]
pub fn preview_arena_stop(key: String) -> Result<(), String> {
    crate::preview::stop_arena_preview(&key);
    Ok(())
}

fn validate_target_port(port: u16) -> Result<(), String> {
    if port == 0 {
        return Err("Port 0 is not a valid target port".to_string());
    }
    // Block well-known service ports to prevent the proxy from being used to probe internal services
    const BLOCKED: &[u16] = &[
        22, 23, 25, 53, 110, 135, 139, 143, 445, 993, 995, 2375, 3306, 3389, 5432, 6379, 6443,
        8500, 9090, 27017,
    ];
    if BLOCKED.contains(&port) {
        return Err(format!(
            "Port {} is reserved for system services and cannot be used as a proxy target",
            port
        ));
    }
    Ok(())
}

#[spacron_rpc_macro::spacron_command]
pub fn preview_set_preferred_local_host(
    host: Option<String>,
    state: State<AppState>,
) -> Result<(), String> {
    state.preview_manager.set_preferred_local_host(host)
}

#[spacron_rpc_macro::spacron_command]
pub fn preview_get_target_port(state: State<AppState>) -> Result<u16, String> {
    Ok(state.preview_manager.get_target_port())
}

#[spacron_rpc_macro::spacron_command]
pub fn preview_get_proxy_port(state: State<AppState>) -> Result<Option<u16>, String> {
    Ok(state.preview_manager.get_proxy_port())
}

#[spacron_rpc_macro::spacron_command]
pub fn preview_clear_proxy_target(state: State<AppState>) -> Result<(), String> {
    state.preview_manager.clear_proxy_target()
}

/// Validates that a URL is safe to open in the browser.
/// Returns the canonical URL string if valid, or an error message.
pub fn validate_browser_url(url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(url).map_err(|_| "Invalid URL".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only HTTP and HTTPS URLs are allowed".to_string());
    }
    Ok(parsed.as_str().to_string())
}

/// Open a URL in the system's default web browser.
#[spacron_rpc_macro::spacron_command]
pub async fn preview_open_in_browser(url: String, app: crate::rpc::HostHandle) -> Result<(), String> {
    let canonical = validate_browser_url(&url)?;
    app.open_external(&canonical)
        .map_err(|e| format!("Failed to open browser: {}", e))
}

#[spacron_rpc_macro::spacron_command]
pub fn preview_set_active_origin(origin: Option<String>, state: State<AppState>) {
    state.preview_manager.set_active_partition(origin);
}

/// Clear browsing data for the embedded Electron Chromium profile and legacy proxy jar.
#[spacron_rpc_macro::spacron_command]
pub async fn preview_clear_browsing_data(
    app: crate::rpc::HostHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.preview_manager.clear_cookies();
    let _ = app
        .call_shell("browser.clearBrowsingData", serde_json::json!({}))
        .await?;
    Ok(())
}

/// Capture the preview panel region as PNG bytes via Electron's `webContents.capturePage()`.
#[spacron_rpc_macro::spacron_command]
pub async fn preview_capture_screenshot(
    app: crate::rpc::HostHandle,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("Invalid capture dimensions".to_string());
    }

    use base64::Engine;
    let res = app
        .call_shell(
            "browser.captureScreenshot",
            serde_json::json!({ "x": x, "y": y, "width": width, "height": height, "scale": scale }),
        )
        .await?;
    let b64 = res
        .get("pngBase64")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Electron shell returned no screenshot data".to_string())?;
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Invalid screenshot base64: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_browser_url_accepts_https() {
        let result = validate_browser_url("https://example.com");
        assert!(result.is_ok());
        assert_eq!(result.unwrap(), "https://example.com/");
    }

    #[test]
    fn validate_browser_url_accepts_http() {
        let result = validate_browser_url("http://localhost:3000");
        assert!(result.is_ok());
    }

    #[test]
    fn validate_browser_url_rejects_javascript_scheme() {
        let result = validate_browser_url("javascript:alert(1)");
        assert!(result.is_err());
    }

    #[test]
    fn validate_browser_url_rejects_file_scheme() {
        let result = validate_browser_url("file:///etc/passwd");
        assert!(result.is_err());
    }

    #[test]
    fn validate_browser_url_rejects_ms_msdt_scheme() {
        let result = validate_browser_url("ms-msdt:id PCWDiagnostic");
        assert!(result.is_err());
    }

    #[test]
    fn validate_browser_url_rejects_data_uri() {
        let result = validate_browser_url("data:text/html,<script>alert(1)</script>");
        assert!(result.is_err());
    }

    #[test]
    fn validate_browser_url_rejects_invalid_url() {
        let result = validate_browser_url("not a url at all");
        assert!(result.is_err());
    }

    #[test]
    fn validate_browser_url_returns_canonical_form() {
        let result = validate_browser_url("https://example.com/path/../other");
        assert!(result.is_ok());
        let canonical = result.unwrap();
        assert!(canonical.starts_with("https://example.com/"));
    }

    #[test]
    fn validate_browser_url_accepts_https_with_path_and_query() {
        let result = validate_browser_url("https://example.com/path?q=1&r=2");
        assert!(result.is_ok());
    }

    #[test]
    fn validate_browser_url_accepts_http_localhost_with_port() {
        let result = validate_browser_url("http://localhost:5173/");
        assert!(result.is_ok());
    }
}
