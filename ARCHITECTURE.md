# Spacron Architecture Document

## Application Overview

**Spacron** is a local-first, keyboard-driven desktop workspace for building software with AI coding agents. Open a project to get a PTY terminal grid, CodeMirror 6 editor, Git/worktree review tools, a real embedded Chromium browser, and structured chat or terminal panes for 35+ coding CLIs in one window — or run standalone chats and scheduled **Bots** outside any project.

Spacron runs as an **Electron** desktop shell (`electron/`) with a **React 19 + TypeScript** renderer (`src/`) backed by a local headless **Rust daemon** (`spacron-daemon`, built from `src-tauri/daemon/`).

**Core identity:** "Your machine, your accounts, works locally" — no resold AI keys, no cloud lock-in, and every automated workflow has a manual-first path.

---

## 1. Tech Stack

| Layer | Technology | Role |
|---|---|---|
| **Desktop shell** | Electron 45 | Native window, menus, notifications, clipboard, global shortcuts, updater, embedded Chromium `<webview>` browser, in-process CDP |
| **Rust daemon** | Rust (`spacron-daemon`) | Headless local sidecar for PTY sessions, Git/worktrees, filesystem ops & watching, LSP bridge, MCP server, usage accounting, local ONNX speech models |
| **Remote server** | Rust (`spacron-server`) | Optional standalone binary deployed to a user-owned VPS for remote workspaces |
| **Frontend** | React 19 + TypeScript 5.6 | UI, state management, component rendering |
| **Editor** | CodeMirror 6 | Syntax highlighting (15+ languages), Vim mode, LSP diagnostics, multi-cursor, ghost-text completions |
| **Rich text & canvas** | Tiptap 3 + Excalidraw + Three.js | Notes/reading surfaces, Sketch whiteboard, 3D mobile device viewer |
| **Terminal** | xterm.js 5 | PTY terminal rendering with Canvas / WebGL renderers |
| **State (legacy)** | `storeCompat.ts` | Vanilla TS reactive `writable`/`derived`/`get` stores (no Svelte runtime) |
| **State (modern)** | Zustand 5 | Modern state slices under `src/lib/stores/zustand/` |
| **Build & packaging** | Vite 8 + esbuild + `electron-builder` | Renderer HMR/bundling, Electron main/preload bundling, cross-platform installers |
| **IPC & shims** | `preload.ts` + `src/lib/platform/shims/*` | Typed `spacronBridge` over Electron IPC to `spacron-daemon` HTTP/WS RPC |

---

## 2. Project Structure

```text
spacron/
├── electron/                           # Electron desktop shell (TypeScript → dist-electron/)
│   ├── main.ts                         # Window lifecycle, IPC handlers, custom protocols, daemon wiring
│   ├── preload.ts                      # Context-isolated `spacronBridge` exposed to renderer
│   ├── tsconfig.json
│   ├── browser/
│   │   ├── BrowserManager.ts           # Embedded Chromium <webview> registry, bounds, partitions, emulation
│   │   ├── AgentCdpController.ts       # In-process `webContents.debugger` (CDP 1.3) for agent browsing
│   │   ├── OffscreenHtmlRenderer.ts    # Hidden Chromium renderer for chat/bot HTML visual previews
│   │   └── pageTheme.ts                # Light/dark theme emulation & Sec-CH-Prefers-Color-Scheme hints
│   ├── daemon/
│   │   ├── DaemonSupervisor.ts         # Spawns `spacron-daemon`, passes 256-bit secret via stdin, HTTP/WS RPC
│   │   └── channelBatcher.ts           # 8 ms / 64 KB binary PTY stream batching across Electron IPC
│   └── native/
│       ├── desktopIndicator.ts         # Live recording/status indicator
│       ├── factoryReset.ts             # Clean state reset markers
│       ├── shortcuts.ts                # Global shortcuts (including computer-use emergency stop)
│       ├── updater.ts                  # electron-updater integration against `spacron-releases`
│       ├── webSession.ts               # Isolated sign-in web sessions
│       └── windowsNotificationIdentity.ts
├── src-tauri/                          # Rust Cargo workspace (retained directory name for path stability)
│   ├── Cargo.toml
│   ├── daemon/src/main.rs              # `spacron-daemon` headless binary (loopback HTTP/WS + stdin EOF exit)
│   ├── rpc-macro/                      # `#[spacron_command]` proc-macro generating RPC wrappers
│   ├── server/                         # `spacron-server` binary for remote workspaces
│   ├── opener/                         # `spacron-open` helper binary
│   ├── src/
│   │   ├── lib.rs                      # Library root & graceful daemon shutdown
│   │   ├── state.rs                    # AppState shared across daemon RPC handlers
│   │   ├── rpc/                        # RPC router & `registry.rs` (`register_commands!`)
│   │   ├── commands/                   # ~40 command modules:
│   │   │   ├── terminal.rs             # PTY session management
│   │   │   ├── file_system.rs          # File ops + two-layer project path confinement
│   │   │   ├── fs_watch.rs             # Debounced filesystem watching
│   │   │   ├── workspace.rs            # Git operations, worktree isolation, codebase search
│   │   │   ├── project_state.rs        # App-private per-project state
│   │   │   ├── agent_signals.rs        # Declared turn-signal channels
│   │   │   ├── preview.rs              # Local preview proxy & port detection
│   │   │   ├── remote_deploy.rs        # Provisioning/deploying `spacron-server`
│   │   │   ├── remote_relay.rs         # Loopback relay for remote workspaces
│   │   │   ├── usage_stats.rs          # Token/usage accounting across agent CLIs
│   │   │   ├── whisper.rs, parakeet.rs, vad.rs, onnx_runtime.rs  # Local ONNX speech models
│   │   │   ├── mobile.rs, ios_sim.rs, emulator_grpc.rs           # Android / iOS device streaming
│   │   │   └── theme.rs                # Theme loading & switching
│   │   ├── pty/                        # `portable-pty` session lifecycle, registry, shell detection
│   │   ├── workspace/                  # Multi-project model & manager
│   │   ├── preview/                    # Axum loopback HTTP/WS proxy & cookies
│   │   ├── remote/                     # `spacron-server` WebSocket protocol & bot dispatch
│   │   ├── mcp/                        # Loopback MCP server (`report_status`, agent tools, browser/computer-use)
│   │   ├── theme/                      # Theme models, loader, registry
│   │   └── lsp/                        # Language Server Protocol bridge
│   └── icons/                          # Platform app icons
├── src/                                # React 19 + TypeScript frontend
│   ├── main.tsx                        # React entry point
│   ├── App.tsx                         # Root component
│   ├── styles/                         # `global.css` design tokens, glass/wallpaper system, themes
│   └── lib/
│       ├── platform/                   # Electron bridge client & zero-Tauri `@tauri-apps/*` shims
│       ├── components/                 # Feature UI surfaces:
│       │   ├── layout/                 # AppShell, TitleBar, Workspace Dock, SplitLayoutPicker, UpdateCenter
│       │   ├── terminal/               # TerminalPane, TerminalPanel, FloatingPromptBar
│       │   ├── editor/                 # CodeEditor (CodeMirror 6), EditorPanel, EditorTabs
│       │   ├── explorer/               # FileExplorer, FileTree, SourceControl, SearchPanel
│       │   ├── preview/                # PreviewPanel, ElectronBrowserHost, DesignModePanel, PreviewTranslation, YouTubeSearch
│       │   ├── review/                 # Diff viewer & review panel
│       │   ├── orchestrator/           # FleetDashboard, Sessions/WorktreeReviewModal, InboxPanel, AgentHistoryTab
│       │   ├── agents/                 # AgentsPane & agent registry controls
│       │   ├── bots/                   # BotsPanel, BotsSidebar, BotBrowserPane
│       │   ├── automations/            # Per-project scheduled automations
│       │   ├── library/                # Side-by-side chat file reading & media preview pane
│       │   ├── shared/                 # SettingsModal, CommandPalette, McpCatalog/Discover/Controls, SharedSkills, AgentAccountsSection
│       │   ├── workspace/              # ProjectHUD, TasksPanel (board, GitHub/Linear issues & PRs), WelcomeScreen
│       │   ├── sketch/                 # Excalidraw whiteboard room
│       │   ├── mobile/                 # Android emulator / iOS Simulator + Three.js 3D device viewer
│       │   ├── stats/, usage/          # Usage meters, Token Doctor, Codex reset credits
│       │   ├── db/, http/, containers/ # SQLite explorer, HTTP client, Docker containers
│       │   └── toolbox/, problems/     # Dev Toolbox (JWT/JSON/Regex/Epoch/Coder), EnvManager, Diagnostics
│       ├── stores/                     # `storeCompat.ts` stores + `zustand/` slices
│       ├── services/
│       │   ├── backend.ts              # `backendInvoke` seam (local daemon vs remote workspace)
│       │   ├── structured-chat/        # Claude, Codex, Pi, ACP structured sessions, auto-compact, remote control, side chats
│       │   ├── orchestrator/           # Task lifecycle, terminal leases, worktrees, charters, review gate, failover, memory
│       │   ├── bots/                   # Bot runtime, 40+ templates, schedules, connectors, visuals, voice-overs
│       │   ├── automations/            # Scheduled repo automations
│       │   ├── voice-input.ts, realtime-voice.ts, voice-refinement.ts, read-aloud.ts, transcription-hotkey.ts
│       │   ├── media-generation.ts     # Image & video generation provider routing
│       │   ├── mcp-servers.ts          # MCP server reconciliation & per-agent config management
│       │   ├── ai-keychain.ts          # OS keychain secret storage
│       │   └── lsp/, completion/, editor/, git/
│       ├── types/, utils/, actions/, react/
├── static/                             # Bundled icons (`icon*.png`, `agent-icons/*.png`), fonts, wallpapers
├── website/                            # Marketing & licensing site (Next.js 15 App Router)
├── scripts/                            # ESM build, Electron dev/bundle, release-notes & updater scripts
├── docs/                               # Guides, security model, feature reference, design specs
├── .spacron/memory/                    # Shared agent memory index and topic notes
├── electron-builder.yml                # Cross-platform installer packaging config
├── package.json
├── vite.config.js
└── tsconfig.json
```

---

## 3. Process Boundary & Communication Model

```text
┌──────────────────────────────────────────────────────────────────────┐
│  Electron Renderer (React 19 + TypeScript, sandboxed + contextIso)   │
│  Stores & Services ──► shims/core.ts ──► window.spacronBridge        │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ Electron IPC (`spacron:rpc`, `spacron:event`,
                                │ `spacron:channel-json`, `spacron:channel-binary`)
┌───────────────────────────────▼──────────────────────────────────────┐
│  Electron Main Process (`electron/main.ts`)                          │
│  ├── DaemonSupervisor (direct node:http RPC + WS binary/event hub)   │
│  ├── BinaryChannelBatcher (8 ms / 64 KB PTY output batching)         │
│  ├── BrowserManager + AgentCdpController (in-process CDP 1.3)        │
│  └── Custom protocols (`spacron-app://`, `spacron-asset://`)         │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ Loopback HTTP/WS (Bearer 256-bit launch secret)
                                │ + open stdin pipe (EOF triggers graceful exit)
┌───────────────────────────────▼──────────────────────────────────────┐
│  Local Rust Daemon (`spacron-daemon`, `src-tauri/daemon/`)           │
│  ├── `#[spacron_command]` RPC registry (`src-tauri/src/rpc/`)        │
│  ├── AppState (Workspace, PTY, LSP, ACP, Pi, Preview, Themes)        │
│  ├── Loopback MCP Server (`spacron-mcp`)                             │
│  └── Local ONNX speech runtime (Whisper, Parakeet, Silero VAD)       │
└──────────────────────────────────────────────────────────────────────┘
```

### Key Process Invariants

- **Zero-Tauri frontend shims:** `vite.config.js`, `vitest.config.ts`, and `tsconfig.json` alias `@tauri-apps/*` imports to pure Electron-bridge shims in `src/lib/platform/shims/*` (with safe no-op fallbacks in unit tests). No `@tauri-apps/*` packages are installed.
- **Per-launch secret & orphan prevention:** `DaemonSupervisor.ts` writes a 256-bit random hex token to `spacron-daemon`'s stdin line 1 and holds stdin open. The daemon never accepts the secret via CLI args, and stdin EOF triggers `spacron_lib::shutdown_daemon` so no daemon outlives a crashed Electron process.
- **Bearer token never enters the renderer:** The renderer accesses allowlisted local files via the privileged `spacron-asset://local/?path=...` protocol, which Electron's main process proxies to the daemon with the bearer token attached.
- **Direct HTTP RPC (no Undici timeout):** Electron-to-daemon RPC calls use direct `node:http` requests so long-running ACP/agent turns never trip Undici's 300-second timeout.
- **Remote workspace seam (`backend.ts`):** `backendInvoke` routes project commands either to the local daemon or across the authenticated WebSocket relay to a user-owned `spacron-server` instance.

---

## 4. State Management (Dual System)

### 4.1 `storeCompat.ts` (Legacy — vanilla TS reactive stores)

Originally modeled after Svelte stores, reimplemented as plain TypeScript in `src/lib/stores/storeCompat.ts`:

- `writable<T>(initial)` — reactive container with `.set()`, `.update()`, `.subscribe()`
- `get<T>(store)` — synchronous one-shot read
- `derived<S, T>(stores, fn)` — derived reactive values

React components subscribe via `src/lib/react/useStore.ts`. Major core stores (`orchestrator.ts`, `terminal.ts`, `workspace.ts`, `settings.ts`) continue to use this layer.

### 4.2 Zustand 5 (`src/lib/stores/zustand/`)

Modern slices migrated incrementally to Zustand (`create()`), including `orchestrator.ts`, `settings.ts`, `layout.ts`, `editor.ts`, `gitStatus.ts`, `explorer.ts`, `theme.ts`, `notification.ts`, and `snapshot.ts`. New state slices should prefer Zustand.

---

## 5. Core Subsystems

### 5.1 Agent Fleet, Structured Chat & Orchestration

Spacron ships **35+ coding CLI presets** (`src/lib/stores/runs.ts`), multi-account sign-in per provider (`AgentAccountsSection.tsx`), and two interchangeable views per agent pane (`Ctrl+Shift+J`):

- **Structured Chat (`src/lib/services/structured-chat/`):** Native protocol adapters for **Claude Code** (`claude-session.ts`), **Codex** (`codex-session.ts`), **Pi** (`pi-session.ts`), and **ACP** agents (`acp-session.ts` — Antigravity, OpenCode, Cursor, Hermes, Grok, Copilot, Kimi, OMP, etc.). Supports live model and reasoning-effort pickers, mid-turn follow-up queueing, background task cards, side chats, inline rendered HTML visuals (`OffscreenHtmlRenderer.ts`), configurable **auto-compact** limits, **Token Saver**, **Token Doctor**, and mobile **Remote Control** (`claude-remote.ts` / Codex RC).
- **Terminal View (`src/lib/components/terminal/`):** Direct PTY access via xterm.js on the exact same conversation.
- **Orchestrator & Worktrees (`src/lib/services/orchestrator/`):** Splits goals into sub-tasks with disjoint file charters, runs agents either directly in the main repo or in isolated Git worktrees (`.spacron/worktrees/<branch>`), monitors declared turn completions (`agent-hook-signals.ts`, `report_status`), handles **agent failover** when an account nears quota limits, surfaces completions/inputs in the **Inbox**, and provides **Sessions** diff review with one-click **Bring in** staging.

### 5.2 Embedded Chromium Browser & Agent Browsing

`src/lib/components/preview/ElectronBrowserHost.tsx` mounts real Chromium `<webview>` tabs inside the workspace:

- **Persistent encrypted logins & per-site isolation:** Managed in Electron sessions (`persist:spacron-browser`), plus separate browser partitions for Bots (`BotBrowserPane.tsx`) and Standalone Chats.
- **Design Mode (`DesignModePanel.tsx`):** Inspect any DOM element, capture computed styles and a screenshot, and send structured visual context directly to an agent.
- **In-process Agent CDP (`electron/browser/AgentCdpController.ts`):** Attaches Electron's in-process `webContents.debugger` (CDP 1.3) — never opening a `--remote-debugging-port` — so project agents and bots can navigate, click, type, and inspect pages visibly in the right sidebar or silently in a background tab.
- **Theme sync, translation & YouTube:** `electron/browser/pageTheme.ts` keeps `prefers-color-scheme` and `Sec-CH-Prefers-Color-Scheme` aligned with the app theme; `PreviewTranslation.tsx` translates pages in place using a tool-locked agent; `YouTubeSearch.tsx` provides built-in search and playback.

### 5.3 Standalone Chats, Bots & Automations

- **Standalone Chats (`standalone-structured.ts`):** Open conversations without a project, with a dedicated browser pane and side-by-side file/media preview (`LibraryPanel.tsx`).
- **Bots (`src/lib/services/bots/`, `src/lib/components/bots/`):** Scheduled and on-demand agents outside projects, with 40+ templates (`templates.ts`), a conversational **Bot Builder**, OAuth/MCP connectors (Gmail, Google Calendar, GitHub, Linear, Sentry, Stripe, PostHog, Canva), dedicated Bot Browser, gated Computer Use, voice-overs, and image/video generation. Prompts up to 50,000 characters spill safely to temp files when exceeding CLI arg limits.
- **Project Automations (`src/lib/components/automations/`):** Scheduled recurring tasks bound to a project repo.

### 5.4 MCP Registry, Plugin Marketplaces & Shared Skills

- **MCP Controls & Registry (`McpControls.tsx`, `McpDiscover.tsx`, `McpCatalog.tsx`):** Daily MCP Registry discovery and search, plus per-agent and per-project server toggles across Claude Code, Codex, Antigravity, Copilot, Grok, and Cursor.
- **Plugins & Shared Skills (`McpPlugins.tsx`):** Install compatible plugins from Claude, Codex, Antigravity, Copilot, and Cursor catalogs, and install/import shared agent skill folders distributed to supported agents.

### 5.5 Voice, Dictation & Speech

Voice is split into three clean paths:

1. **Dictation (`Ctrl+Shift+M`):** `transcription-hotkey.ts`, `voice-input.ts`, and `voice-refinement.ts` capture microphone input into the focused text field, editor, or terminal (terminals stay verbatim; prose fields can run cleanup). Offline STT runs natively in Rust via ONNX Runtime (`whisper.rs`, `parakeet.rs`, `vad.rs` with Silero VAD).
2. **Realtime Conversation (`Left Alt` tap):** `realtime-voice.ts` connects directly to realtime speech-to-speech engines (OpenAI Realtime WebRTC / xAI Grok Realtime WebSocket).
3. **Read Aloud & Bot Voice-overs (`read-aloud.ts`, `readAloud.ts`):** On-demand playback and bot narration via Microsoft Edge TTS, offline Kokoro, local speech servers (Ollama / LM Studio), or cloud speech engines (OpenAI, ElevenLabs, Gemini, Groq, xAI).

---

## 6. Rust Daemon Architecture (`src-tauri/`)

### 6.1 AppState (`src-tauri/src/state.rs`)

```text
AppState (Arc<AppState> shared across RPC handlers)
├── workspace_manager: WorkspaceManager   (open projects, active project, recent list)
├── pty_manager: Arc<PtyManager>          (DashMap<u32, PtySession>, portable-pty)
├── lsp_bridge: LspBridge                 (language server sessions)
├── preview_manager: PreviewManager       (loopback Axum proxy & port detection)
├── acp_manager: Arc<AcpManager>          (ACP agent subprocess connections)
├── pi_manager: Arc<PiManager>            (Pi agent sessions)
├── theme_registry: ThemeRegistry         (built-in + custom JSON themes)
├── write_rate_limiter: WriteRateLimiter  (1 MB/s per-session PTY write cap)
└── config_dir: PathBuf                   (OS-standard Spacron config directory)
```

### 6.2 Command Registration

Every daemon RPC command is annotated with `#[spacron_command]` (`src-tauri/rpc-macro/`) and registered in `src-tauri/src/rpc/registry.rs` (`register_commands!`). Path-bearing commands pass through two-layer confinement in `commands/file_system.rs`.

### 6.3 PTY Streaming

`portable-pty` provides ConPTY on Windows and POSIX `openpty` on macOS/Linux. Each `PtySession` reads output on a dedicated reader thread and streams binary frames over loopback WebSocket to `electron/daemon/channelBatcher.ts`, which batches bursts over an 8 ms / 64 KB window before forwarding to xterm.js in the renderer.

---

## 7. Design System (`src/styles/global.css`)

- **Unified panel surface:** `--app-surface: #101010` in dark mode and `#efefef` in light mode, using flat `1px` hairline outlines (`--surface-outline`) without heavy drop shadows.
- **Adaptive glass & wallpapers:** Optional custom wallpapers with tunable panel opacity (`MIN_PANEL_OPACITY`), blur, vibrancy, and contrast grading that automatically preserve text legibility.
- **Typography:** System UI / Inter (`--font-sans`), Manrope Display for display accents, and JetBrains Mono (`--font-mono`) for editor and terminal surfaces.
- **Layouts & Workspace Dock:** Split and Focus layouts, full-screen room zoom, and a Workspace Dock for minimized panels.
- **Themes:** JSON theme files managed by `ThemeRegistry` and synced into the embedded Chromium browser via `prefers-color-scheme` emulation.

---

## 8. Build & Verification

| Task | Command |
|---|---|
| Run full desktop app in dev | `npm run dev:electron` (or `npm run dev:app`) |
| Build Rust daemon (dev, no whisper) | `npm run daemon:build` |
| Frontend dev server only | `npm run dev` (Vite on port 1420) |
| Type-check renderer | `npm run check` |
| Type-check Electron shell | `npm run check:electron` |
| Build renderer + Electron bundles | `npm run build && npm run build:electron` |
| Package desktop installer | `npm run dist:electron` |
| Run unit tests | `npm test` (Vitest) / `cargo test` (from `src-tauri/`) |
| Live daemon smoke test | `node scripts/smoke-test-daemon.mjs` |
| Build marketing website | `cd website && npm run build` |

---

## 9. Key Architectural Decisions

| Decision | Rationale |
|---|---|
| **Electron shell + local Rust daemon** | Gives Spacron a real embedded Chromium browser, consistent cross-platform rendering, and in-process CDP while keeping PTYs, Git/worktrees, file watching, MCP, and native ONNX speech in fast, memory-safe Rust (migrated in v5.2.0). |
| **Zero-Tauri frontend shims** | Aliasing `@tauri-apps/*` to `src/lib/platform/shims/*` kept the React codebase clean during the Electron transition with zero `@tauri-apps/*` packages installed. |
| **In-process CDP (no debug port)** | Driving `<webview>` tabs via `webContents.debugger` avoids exposing a local Chrome remote debugging port to other processes on the machine. |
| **React 19 + dual stores (`storeCompat` + Zustand)** | Type-safe TSX ecosystem with incremental migration from legacy reactive stores to Zustand without shipping a second framework runtime. |
| **Local ONNX STT + multi-engine TTS** | Offline Whisper/Parakeet + Silero VAD keep dictation private and responsive; Read Aloud and Bot Voice-overs optionally connect Edge TTS, offline Kokoro, local speech servers, or cloud voices. |
| **Shared checkout + optional Git worktrees** | Agents can collaborate in the main checkout under disjoint file charters or isolate on `.spacron/worktrees/<branch>` and merge cleanly via Sessions → **Bring in**. |
| **BYO-account / BYO-key local-first model** | Users run the agent subscriptions and API keys they already pay for; credentials stay in the OS keychain and local provider config. |
