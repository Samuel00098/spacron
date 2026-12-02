# Electron shell + Rust daemon architecture

Spacron runs as an Electron desktop shell (`electron/`) backed by the Rust core as a headless local sidecar (`spacron-daemon`, built from `src-tauri/daemon/`). Legacy Tauri crates, plugins, `tauri.conf.json`, `build.rs`, and `@tauri-apps/*` npm packages have been removed; `src-tauri/` stays as the Rust workspace directory so existing paths, icons, and `spacron-server` / `spacron-open` builds stay stable.

## Invariants that span files

- **Command registration (`#[spacron_command]`):** `src-tauri/rpc-macro/` generates `__spacron_rpc_<fn>` wrappers registered in `src-tauri/src/rpc/registry.rs` (`register_commands!`). Add every new command there.
- **Per-launch secret & orphan prevention:** `electron/daemon/DaemonSupervisor.ts` writes a 256-bit random hex token to `spacron-daemon`'s stdin line 1 and keeps stdin open. `spacron-daemon` never accepts the token via CLI args, and stdin EOF triggers graceful shutdown (`spacron_lib::shutdown_daemon`) so no daemon can outlive a crashed Electron process.
- **Bearer token never enters the renderer:** `electron/main.ts` registers privileged `spacron-asset://local/?path=...` (proxying to `http://127.0.0.1:<port>/asset` with `Authorization: Bearer <token>`) and `spacron-app://app/...` (serving `dist/` in packaged builds).
- **Zero-Tauri frontend shims:** `vite.config.js`, `vitest.config.ts`, and `tsconfig.json` alias `@tauri-apps/*` directly to pure Electron-bridge modules in `src/lib/platform/shims/*` (with safe no-op fallbacks in unit tests). No `@tauri-apps/*` packages are installed.
- **DOM-embedded `<webview>` browser & agent CDP:** `src/lib/components/preview/ElectronBrowserHost.tsx` renders Chromium `<webview>` tabs (sharing the general persistent session `persist:spacron-browser`, hidden via `visibility: hidden` — never `display: none`) and registers each guest `webContentsId` with `electron/browser/BrowserManager.ts`. `electron/browser/AgentCdpController.ts` attaches in-process `webContents.debugger` (`1.3`) — never `--remote-debugging-port` and never `browser_run_code_unsafe`. If no `<webview>` tab is mounted when an agent calls `browser_navigate`, it emits `browser:agent-open-preview` so `mcpBridge.ts` opens the in-app Browser panel and waits briefly for the guest tab to attach before falling back to a headless `WebContentsView`.
- **Unified browser toggle (`agentPreviewBrowser`):** Settings → Agents → Browser and Settings → MCP expose one "In-app browser" toggle (default ON) controlling structured chat, terminal agents (`spacron-mcp` via `mcp_set_browser_control` + `tools/list_changed`), and built-in chat (`registerPreviewBrowser` + `browser_call_tool`).
- **Electron clipboard API (v41+):** Electron 41 removed sync `clipboard.readImage`/`writeImage`; `electron/main.ts` uses async `clipboard.read()` / `clipboard.write([new ClipboardItem({ 'image/png': blob })])`.

## Running & verifying

- `npm run daemon:build` — build `spacron-daemon` (`--no-default-features`, skips whisper cmake)
- `npm run dev:electron` (or `npm run dev:app`) — build Electron bundles + start Vite + launch Electron with `spacron-daemon`
- `node scripts/smoke-test-daemon.mjs` — live smoke test (auth 401, RPC, MCP CDP tools, binary WS PTY echo, stdin-EOF shutdown)
- `npm run check:electron && npm run build:electron && npm run build` — verify TS + Electron + Vite bundles
