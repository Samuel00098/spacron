# Electron Migration Plan: Electron Shell + Rust Daemon + Native In-App Browser (CDP)

> **Goal:** Move Spacron from Tauri 2 (system WebView + iframe reverse proxy + external Playwright MCP) to an **Electron desktop shell** backed by the **existing Rust core as a local sidecar daemon**, giving users a full Chromium in-app browser (`WebContentsView`) that **all coding agents and the orchestrator drive directly via in-process CDP** — replacing external Playwright.

---

## 1. Codebase Audit Summary (Measured)

| Surface | Measured Size | Key Finding |
|---|---|---|
| Rust backend (`src-tauri/src/`) | 128 files · 84,645 lines · 434 `#[tauri::command]` | `AppState` (`src-tauri/src/state.rs`) has **zero** `tauri::` types. |
| Rust `AppHandle` / `WebviewWindow` / `.emit()` | **22 files** (53 `AppHandle`, 20 `.emit(`, 6 `WebviewWindow`, 5 `with_webview`) | Coupling is much smaller and cleaner than expected. |
| Rust `tauri::ipc::Channel<T>` streams | **5 files** (`terminal.rs`, `lsp.rs`, `mobile_stream.rs`, `emulator_grpc.rs`, `ios_sim.rs`) | `pty/session.rs` already abstracts `DataSink` and `ExitSink` traits. |
| Frontend (`src/`) | 790 files · 195,873 lines | Only **154 `@tauri-apps/*` imports** total. |
| Frontend `@tauri-apps/api/core` | 124 imports (`invoke`, 20 `convertFileSrc` calls) | Swappable behind one preload/transport shim. |
| Frontend non-core `@tauri-apps/*` | 30 imports (`14 event`, `10 window`, `2 dialog`, `2 clipboard`, `1 notification`, `1 updater`) | Tiny surface; maps 1:1 to Electron main-process APIs. |

### Why Electron + Rust Sidecar (Not Full Node Rewrite, Not Tauri Multi-WebView)
1. **Keep all 84.6k lines of Rust:** PTY (`portable-pty`, `sysinfo` process-tree kill), offline STT (`whisper-rs`, `ort` Parakeet), Win32 computer-use (`xcap`, UI Automation, DWM), bundled `rusqlite`, OS `keyring`, `notify` watcher, MCP server + OAuth proxy, LSP bridge, and the lean single-binary `spacron-server` for remote VPS boxes all stay untouched in Rust.
2. **Why Tauri 2 multi-webview isn't enough:** Tauri's `WebviewBuilder` uses WebView2 (Windows), WKWebView (macOS), and WebKitGTK (Linux). Only WebView2 speaks CDP — macOS and Linux cannot give agents unified Playwright-grade accessibility snapshots, trusted input, and network/console inspection.
3. **Why Electron wins:** Every OS runs identical Chromium. `WebContentsView` gives a real embedded browser, and `webContents.debugger.attach('1.3')` gives in-process CDP across Windows, macOS, and Linux with zero external Playwright install and no open `--remote-debugging-port`.

---

## 2. Target Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Electron Main Process (electron/)                                       │
│                                                                         │
│  ├── Main BrowserWindow                                                 │
│  │     ├── Shell WebContentsView   ──► React/Vite UI (dist/ or :1420)   │
│  │     └── Browser WebContentsView(s) ► Real Chromium tabs              │
│  │           ├── Persistent partition (persist:spacron-browser)         │
│  │           ├── Native DevTools + capturePage() + OAuth popups         │
│  │           ├── Isolated-world Orca Design Mode inspector              │
│  │           └── AgentCdpController (webContents.debugger 1.3)          │
│  ├── Overlay Windows                                                    │
│  │     ├── Computer-use indicator (replaces desktop/indicator.rs)       │
│  │     └── Web-session login window (replaces commands/web_session.rs)  │
│  ├── Native OS Bridge                                                   │
│  │     └── dialog, clipboard, Notification, globalShortcut,             │
│  │         single-instance, autoUpdater, spacron-asset:// protocol      │
│  └── Daemon Supervisor (spawns & authenticates spacron-daemon)          │
└──────────────────────────────▲──────────────────────────────────────────┘
                               │ Loopback WS + HTTP (ephemeral port +
                               │ per-launch random bearer token)
┌──────────────────────────────▼──────────────────────────────────────────┐
│ Rust Local Daemon (spacron-daemon, built from src-tauri/ core)          │
│                                                                         │
│  ├── All 434 RPC commands (auto-registered via #[spacron_command])      │
│  ├── Event bus (20 events → pushed over WS to Electron shell)           │
│  ├── Multiplexed binary/JSON streams (PTY, LSP, mobile/iOS video)       │
│  ├── Existing subsystems: PTY, git/worktrees, Whisper/Parakeet,         │
│  │   Win32 computer-use, SQLite, keyring, fs_watch, remote relay        │
│  └── spacron-mcp HTTP+SSE server (port for Claude/Codex/Gemini/etc.)    │
│        └── browser_* tools ──► RPC call back to Electron CDP controller │
└─────────────────────────────────────────────────────────────────────────┘
```

### Security Invariants Preserved
- **Per-launch secret:** Electron generates a 256-bit random token and passes it to `spacron-daemon` via stdin/env (never CLI args). Every HTTP/WS request requires it.
- **No exposed CDP port:** Agents never get a raw `--remote-debugging-port`. All agent browser actions go through `spacron-mcp` → Electron `AgentCdpController` using in-process `webContents.debugger`, respecting tab scoping, approval/taint rules, and excluding `browser_run_code_unsafe`.
- **Context isolation:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` on both the shell view and every in-app browser tab.
- **Web-session cookies stay out of renderer:** OpenCode/MiniMax/Cursor login windows extract allowlisted cookies in Electron's main process and send them straight to the Rust daemon's OS keychain (`keyring`) — the React renderer still never sees cookie values.

---

## 3. File-by-File Coupling Breakdown (What Changes in Rust)

Only **22 files** in `src-tauri/src/` use `AppHandle`, `WebviewWindow`, `with_webview`, or `.emit(`:

### Category A — Pure Event Emission (16 files, mechanical swap)
Replace `app: tauri::AppHandle` + `app.emit(name, payload)` with `host: HostHandle` + `host.emit(name, payload)`:
- `src-tauri/src/commands/agent_signals.rs` (`agent-signal`)
- `src-tauri/src/commands/chatgpt.rs` (`chatgpt-login-finished`)
- `src-tauri/src/commands/fs_watch.rs` (`fs-change`)
- `src-tauri/src/commands/github.rs` (GitHub auth/device events)
- `src-tauri/src/commands/launch.rs` (`app:open-paths`)
- `src-tauri/src/commands/mcp_oauth.rs` (`mcp:opening-browser`)
- `src-tauri/src/commands/models.rs` (`download-progress`, `download-cancelled`, `download-error`)
- `src-tauri/src/commands/secrets/agent_turn.rs` (`ai-agent-delta`)
- `src-tauri/src/commands/secrets/agent_turn/capabilities.rs` (`model-capabilities-updated`)
- `src-tauri/src/commands/images.rs`, `file_system.rs`, `chat_workspace.rs`, `parakeet.rs` (`AppHandle` path/state/emit lookups)
- `src-tauri/src/acp.rs`, `commands/acp.rs`, `pi.rs`, `commands/pi.rs` (streaming events)

### Category B — Streaming `Channel<T>` (5 files, clean trait swap)
Replace `tauri::ipc::Channel<T>` with `RpcChannel<T>` backed by multiplexed frames on the daemon WebSocket (same binary framing `src-tauri/src/remote/mod.rs` already uses):
- `src-tauri/src/commands/terminal.rs` + `src-tauri/src/pty/session.rs` (`DataSink` / `ExitSink` already abstracted!)
- `src-tauri/src/commands/lsp.rs`
- `src-tauri/src/commands/mobile_stream.rs`
- `src-tauri/src/commands/emulator_grpc.rs`
- `src-tauri/src/commands/ios_sim.rs`

### Category C — Replaced by Electron Main Process (5 files)
- `src-tauri/src/lib.rs` → Tauri builder, plugins, macOS vibrancy, Linux WebKitGTK workarounds, Windows WebView2 hacks replaced by `electron/main.ts` + `src-tauri/daemon/src/main.rs`.
- `src-tauri/src/commands/preview.rs` (and `webview2-com` / `objc2-web-kit` / `cairo-rs` screenshot code) → Electron `WebContentsView` + `webContents.capturePage()`.
- `src-tauri/src/commands/web_session.rs` → Electron main-process `BrowserWindow` + `session.cookies.get({ url })` writing allowlisted cookies to Rust keychain RPC.
- `src-tauri/src/desktop/indicator.rs` → Electron borderless click-through `BrowserWindow` (`focusable: false`, `setIgnoreMouseEvents(true)`, `showInactive()`, loading `static/desktop-indicator.html`).
- `src-tauri/src/commands/notification.rs` → Electron `Notification` API (with click-to-focus main window).

### Category D — Eliminated After Phase 4
- `src-tauri/src/commands/browser_tools.rs` (856 lines of pinned `@playwright/mcp` installer, npx PATH workarounds, external Chromium manager) → replaced by native in-app browser CDP bridge.
- `src-tauri/src/preview/` (Axum HTML-rewriting reverse proxy, cookie jar encryption, injected `INSPECTOR_SNIPPET`/`NAV_SNIPPET`/`SCROLL_SNIPPET`) → removable once `WebContentsView` handles local + external browsing (keep only a minimal local-file route if needed, or serve via Electron custom protocol).

---

## 4. Phased Migration Plan

> **Strategy: Parallel coexistence until Phase 2 is green.** Keep Tauri compiling while bringing up `spacron-daemon` + `electron/`, so you are never stuck in a broken repo mid-migration.

### Phase 1 — Decouple Rust Core & Build `spacron-daemon` (~4–6 days)
1. **Create `src-tauri/rpc-macro/` proc-macro crate:**
   - Implement `#[spacron_command]` attribute macro that mirrors `#[tauri::command]`'s exact serde camelCase↔snake_case argument unpacking, `Result<T, E>` serialization, `State<AppState>` / `HostHandle` / `RpcChannel<T>` injection, and registers each function into a central `RpcRegistry`.
   - Gate `tauri` behind a Cargo feature (`tauri-shell`, default-on during migration) so both the legacy Tauri binary and the new headless `spacron-daemon` compile from the same `spacron_lib`.
2. **Introduce `HostHandle` (`src-tauri/src/host.rs`):**
   - Trait/struct exposing `.emit(event, payload)`, `.config_dir()`, `.resource_dir()`, and `.call_shell(method, params)` (reverse RPC for daemon → Electron actions like desktop indicator updates, browser CDP calls, and OS notifications).
   - Migrate the 16 Category A files and 5 Category B streaming files from `tauri::AppHandle` / `tauri::ipc::Channel` to `HostHandle` / `RpcChannel`.
3. **Create `src-tauri/daemon/` binary crate (`spacron-daemon`):**
   - Boots `AppState::new(config_dir)` + Axum loopback server on `127.0.0.1:0` (prints `{ port }` JSON handshake to stdout, reads auth token from stdin).
   - Exposes:
     - `POST /rpc/:cmd` (or JSON-RPC over WS) for all 434 commands
     - `GET /ws` multiplexed WebSocket for server→client events (`listen`) and binary/JSON `RpcChannel` streams (PTY, LSP, mobile video)
     - `GET /asset?path=...` (confined to allowed asset scope, replacing Tauri's `asset://` protocol)
     - Existing `spacron-mcp` HTTP+SSE server
4. **Verify Phase 1:** `cargo test` passes + a small smoke test connects to `spacron-daemon` over loopback WS and runs file read, git status, and a PTY echo session.

### Phase 2 — Electron Shell & Drop-In Frontend Bridge (~3–4 days)
1. **Add `electron/` directory + TypeScript build (`esbuild`/`tsup`):**
   - `electron/main.ts`: single-instance lock (`app.requestSingleInstanceLock()` + `second-instance` → `app:open-paths`), spawns & supervises `spacron-daemon` (clean shutdown + kill-on-exit), creates frameless main `BrowserWindow` (`minWidth: 960, minHeight: 640`, macOS vibrancy/hiddenInset titlebar).
   - `electron/preload.ts`: exposes `window.__spacronBridge` (`invoke`, `listen`, `createChannel`, `convertFileSrc`, window controls, native drag-drop path extraction via `webUtils.getPathForFile`, dialog, clipboard, notification, updater).
   - `electron/native/`:
     - `webSession.ts` (replaces `commands/web_session.rs` — real vendor login popup + allowlisted cookie extraction → daemon keychain)
     - `desktopIndicator.ts` (replaces `desktop/indicator.rs` — click-through non-activating overlay)
     - `shortcuts.ts` (computer-use stop shortcut `Ctrl+Alt+Esc` on macOS/Linux)
2. **Frontend compatibility shim (`src/lib/platform/`):**
   - Add Vite alias (or thin wrapper module) mapping `@tauri-apps/api/core`, `@tauri-apps/api/event`, `@tauri-apps/api/window`, and the 4 `@tauri-apps/plugin-*` modules to `window.__spacronBridge`.
   - **Bonus:** Update `html5-dnd` surfaces if desired, while keeping `onDragDropEvent` shim working immediately via preload `webUtils.getPathForFile` so zero existing drag-drop components break on Day 1.
   - Update `src/lib/utils/tauri.ts`, `src/lib/utils/clipboard.ts`, `src/lib/stores/zustand/notification.ts`, `src/lib/stores/zustand/updater.ts`.
3. **Verify Phase 2:** Full Spacron app boots in Electron (`npm run dev:electron`), opens projects, runs terminals, chat mode, git, LSP, file watcher, Whisper/Parakeet, and MCP — full parity with Tauri build.

### Phase 3 — Real Chromium In-App Browser (`WebContentsView`) (~4–5 days)
1. **`electron/browser/BrowserManager.ts`:**
   - Manages browser tabs as `WebContentsView` instances attached to the main `BrowserWindow.contentView`.
   - Persistent `session.fromPartition('persist:spacron-browser')` (with Settings → Browser support for clearing cookies/storage/cache and optional per-project profile partitions).
   - Navigation lifecycle events streamed to React (`did-start-loading`, `did-stop-loading`, `did-navigate`, `did-navigate-in-page`, `page-title-updated`, `page-favicon-updated`, `did-fail-load`).
   - Proper `setWindowOpenHandler`: OAuth/auth popups open as real popup `BrowserWindow` sharing the same session partition; normal new-tab requests open a new tab inside Spacron's Browser panel.
   - Docked/undocked DevTools toggle (`openDevTools` / `closeDevTools`).
   - Device emulation & zoom (`webContents.enableDeviceEmulation`, `setZoomFactor`) matching `viewportPresets.ts`.
2. **Airspace / Overlay Manager (`PreviewPanel.tsx` ↔ `BrowserManager`):**
   - Sync `WebContentsView` bounds via `ResizeObserver` + window resize + room visibility (`stage-hidden` hides the `WebContentsView` without destroying the page, preserving `preview-room-is-persistent`).
   - Whenever `modalOpenCount > 0`, a floating menu/command palette overlaps the browser rect, or **Draw/Annotation Mode** (`PreviewAnnotationOverlay`) activates:
     1. Capture `const img = await webContents.capturePage()` (~10–25ms).
     2. Display the frozen frame in React underneath the modal/canvas.
     3. Hide the `WebContentsView` until the overlay closes, then immediately show it again.
3. **Upgrade Orca Design Mode (`Alt+D`) to native Chromium:**
   - Inject inspector overlay into the active `WebContentsView` via isolated-world CDP (`Page.createIsolatedWorld` + `Runtime.evaluate`) so CSP never blocks it and page JS can't interfere.
   - Element hover/click returns selector, breadcrumb hierarchy, computed styles, attributes, outerHTML, and `webContents.capturePage(rect)` cropped screenshot directly to `DesignModePanel.tsx`.
   - Keep all existing `dispatchPromptToAgent` + Draw/Annotation flows working identically.
4. **Verify Phase 3:** Sign into GitHub/Google/OAuth inside the in-app browser, inspect a local Vite/Next.js dev server with DevTools + Design Mode + Draw overlay, open Command Palette over it cleanly.

### Phase 4 — Agent Browser Automation Over In-App Browser (CDP) (~4–5 days)
1. **`electron/browser/AgentCdpController.ts`:**
   - Attaches `webContents.debugger.attach('1.3')` on demand to any in-app browser tab (with clean detach/re-attach handling if DevTools is opened).
   - Implements the exact Playwright-compatible tool surface already expected by your agents and orchestrator (`ORCHESTRATOR_BROWSER_TOOLS`):
     - **Reading / Inspection:** `browser_snapshot` (via `Accessibility.getFullAXTree` → compact ref-indexed tree `[ref=e1]` matching Playwright MCP's ergonomics), `browser_find`, `browser_take_screenshot` (`Page.captureScreenshot` / `capturePage`), `browser_console_messages` (`Runtime.consoleAPICalled` + `Log.entryAdded`), `browser_network_requests` & `browser_network_request` (`Network.*` ring buffer + `getResponseBody`).
     - **Interaction:** `browser_navigate`, `browser_navigate_back`, `browser_click` (`DOM.resolveNode` → `DOM.getBoxModel` → `Input.dispatchMouseEvent`), `browser_hover`, `browser_type` (`Input.insertText` / key events), `browser_select_option`, `browser_press_key`, `browser_drag`, `browser_handle_dialog`, `browser_wait_for`, `browser_resize`, `browser_evaluate`.
     - **Tab Management:** `browser_tabs` (`list`, `new`, `select`, `close`).
   - **Tab ownership & multi-agent safety:**
     - Each agent session gets an assigned tab binding: either attaches to the currently active user tab (when user wants the agent to inspect/drive their logged-in page) or auto-opens a dedicated tab inside the Browser panel so two parallel agents don't fight over the same tab.
     - Emits `browser:agent-control` state so `PreviewPanel.tsx` displays an active-agent badge (`"<Agent> is browsing this tab · Pause / Take over"`).
2. **Wire into `spacron-mcp` (`src-tauri/src/mcp/mod.rs`) & Orchestrator Chat (`agent-transport.ts`):**
   - Register the `browser_*` tools directly inside `spacron-mcp` (forwarding tool calls over the daemon → Electron reverse RPC channel to `AgentCdpController`).
   - Route the orchestrator chat's browser tool executor directly to the same daemon → Electron CDP channel instead of spawning a stdio `@playwright/mcp` subprocess.
   - Update `mcpBridge.ts` so agent CLI configs (Claude Code, Codex, Gemini, etc.) no longer inject a separate `spacron-playwright` MCP server — they get all `browser_*` tools directly from `spacron-mcp`!
   - Update `src-tauri/src/mcp/html.rs` (`html_preview` / `html_render`) to render via a hidden offscreen Electron `BrowserWindow` instead of `node_with_playwright()`.
3. **Verify Phase 4:**
   - Ask Claude Code / Codex / Orchestrator chat to open localhost, click through a form, read console errors, and take a screenshot — watch it happen live inside Spacron's Browser pane with zero external browser windows.
   - Run two agents in parallel on separate in-app tabs and verify neither clobbers the other.

### Phase 5 — Packaging, Auto-Update & Tauri Cleanup (~2–3 days)
1. Configure `electron-builder` for Windows (NSIS + existing `installer-hooks.nsh` / `.spacron` file association), macOS (DMG + notarization), Linux (AppImage / deb / rpm), bundling `spacron-daemon`, `spacron-server`, and `spacron-open` as `extraResources`.
2. Switch `updater.ts` to `electron-updater` pointing at `Samuel00098/spacron-releases`.
3. Remove `tauri` crate, `tauri-plugin-*`, `webview2-com`, `objc2-web-kit`, `webkit2gtk`, `cairo-rs`, `window-vibrancy`, `commands/browser_tools.rs`, and retired proxy code from `src-tauri/` (renaming `src-tauri/` → `daemon/` or `backend/` once ready).
4. Update `docs/BUILDING.md`, `docs/SECURITY.md`, `ARCHITECTURE.md`, and release scripts (`scripts/sync-version.js`, GitHub Actions).

---

## 5. Key Decisions to Confirm Before Starting Phase 1

1. **Browser profile scoping:** Default to **one shared persistent browser profile** across projects (like Chrome, so you sign into GitHub/Vercel/Stripe once) with an option for per-project isolated profiles — or per-project by default?
2. **Agent tab behavior by default:** When an agent calls `browser_navigate`, should it **reuse the active in-app browser tab** if you have one open (great for "look at what I'm viewing"), or **open its own tab** in the Browser panel so it never navigates away from what you're reading? (Both can be supported — this just picks the default.)
3. **Keep `spacron-daemon` alongside Tauri during Phases 1–2?** Recommended so main stays shippable until Electron reaches full parity.
