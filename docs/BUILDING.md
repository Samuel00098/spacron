# Building Spacron from Source

This guide covers everything you need to build, run, package, and understand the Spacron desktop app.

---

## Table of Contents

1. [Prerequisites](#1-prerequisites)
2. [Clone and Install](#2-clone-and-install)
3. [Development Mode](#3-development-mode)
4. [Production Build & Packaging](#4-production-build--packaging)
5. [Project Structure](#5-project-structure)
6. [Architecture Overview](#6-architecture-overview)
7. [Key Data Flows](#7-key-data-flows)
8. [Troubleshooting](#8-troubleshooting)

---

## 1. Prerequisites

### All Platforms

| Dependency | Version | Installation |
|---|---|---|
| Node.js | 22 LTS (with npm) | https://nodejs.org |
| Rust | Stable (`rustup`) | https://rustup.rs |
| Git | Any modern version | https://git-scm.com |

### Windows

| Dependency | Notes |
|---|---|
| Visual Studio C++ Build Tools | Required by Rust (`MSVC` workload via Visual Studio Installer) |
| LLVM / `clang-cl` (Windows ARM64 release builds only) | Needed when cross-compiling local `whisper.cpp` for `aarch64-pc-windows-msvc` |

Ensure the MSVC toolchain (`x86_64-pc-windows-msvc`) is your active Rust default.

### macOS

| Dependency | Notes |
|---|---|
| Xcode Command Line Tools | `xcode-select --install` |

### Linux (Ubuntu / Debian)

```bash
sudo apt update
sudo apt install -y \
  build-essential \
  cmake \
  libclang-dev \
  libdbus-1-dev \
  pkg-config \
  rpm
```

*(For Linux ARM64 `.deb`/`.rpm` packaging with `electron-builder`, install Ruby + `fpm` and set `USE_SYSTEM_FPM=true`, matching `.github/workflows/release.yml`.)*

### Linux (Fedora / RHEL)

```bash
sudo dnf install -y \
  gcc-c++ \
  cmake \
  clang-devel \
  dbus-devel \
  pkgconf-pkg-config \
  rpm-build
```

---

## 2. Clone and Install

```bash
git clone https://github.com/Samuel00098/spacron.git
cd spacron
npm ci
```

Cargo dependencies are fetched automatically on the first Rust build.

---

## 3. Development Mode

```bash
npm run dev:electron
```

(`npm run dev:app` is an alias for the same script.)

`scripts/dev-electron.js` orchestrates the development environment:

1. Builds the local Rust daemon (`spacron-daemon` via `npm run daemon:build`, with `--no-default-features` so optional local Whisper CMake compilation is skipped during fast dev loops)
2. Compiles `electron/main.ts` and `electron/preload.ts` into `dist-electron/` (`npm run build:electron`)
3. Starts the **Vite dev server** (`npm run dev`) on `http://localhost:1420` with React HMR
4. Launches **Electron**, which spawns `spacron-daemon`, passes a 256-bit launch token over stdin, and opens the main window

Changes to `.tsx`, `.ts`, and `.css` files under `src/` update immediately via Vite HMR. Changes under `electron/` or `src-tauri/` require rebuilding and restarting `npm run dev:electron`.

### Verification & Tests

```bash
npm run check                  # Renderer TypeScript check (tsc --noEmit)
npm run check:electron         # Electron shell TypeScript check
npm test                       # Vitest unit tests
cargo test --manifest-path src-tauri/Cargo.toml   # Rust unit tests
node scripts/smoke-test-daemon.mjs                # Live daemon RPC/WS/MCP smoke test
```

---

## 4. Production Build & Packaging

### Build Rust Sidecars (Release)

Release builds compile three Rust binaries from `src-tauri/` and stage them into `src-tauri/target/release/` so `electron-builder` bundles them under `resources/bin/`:

```bash
cargo build --locked --release --manifest-path src-tauri/Cargo.toml -p spacron-daemon
cargo build --locked --release --manifest-path src-tauri/Cargo.toml -p spacron-server -p spacron-open
```

*(Building `spacron-daemon` separately from `spacron-server` prevents Cargo feature unification from linking `whisper.cpp` into the remote server binary.)*

### Package the Electron App

```bash
npm run dist:electron
```

This runs:
1. `npm run build` — Vite production bundle (`dist/`)
2. `npm run build:electron` — esbuild production bundles (`dist-electron/`)
3. `electron-builder` — packages installers according to `electron-builder.yml`

Packaged artifacts appear in `release/`:

- **Windows:** `Spacron-Setup-<version>-<arch>.exe` (NSIS installer; x64 and ARM64)
- **macOS:** `Spacron-<version>-arm64.dmg` and `.zip` (Apple Silicon)
- **Linux:** `Spacron-<version>-linux-<arch>.AppImage`, `.deb`, and `.rpm` (x64 and ARM64)

See `.github/workflows/release.yml` for the full 5-target release matrix.

---

## 5. Project Structure

```text
spacron/
├── electron/                     # Electron main process & preload bridge
│   ├── main.ts                   # Window, IPC handlers, custom protocols, app lifecycle
│   ├── preload.ts                # Context-isolated `window.spacronBridge`
│   ├── browser/                  # Embedded Chromium `<webview>` manager, in-process CDP, offscreen renderer
│   ├── daemon/                   # `DaemonSupervisor` (HTTP/WS RPC) & `BinaryChannelBatcher`
│   └── native/                   # Updater, global shortcuts, notifications, web sessions
├── src-tauri/                    # Rust Cargo workspace (`spacron-daemon`, `spacron-server`, `spacron-open`)
│   ├── Cargo.toml
│   ├── daemon/src/main.rs        # Headless `spacron-daemon` entrypoint
│   ├── rpc-macro/                # `#[spacron_command]` macro
│   ├── server/                   # Remote workspace server (`spacron-server`)
│   ├── opener/                   # Helper opener binary (`spacron-open`)
│   ├── icons/                    # Application icons
│   └── src/
│       ├── lib.rs                # Library setup & graceful shutdown
│       ├── state.rs              # Shared `AppState`
│       ├── rpc/                  # HTTP/WS RPC router & `registry.rs`
│       ├── commands/             # All `#[spacron_command]` modules (terminal, fs, workspace, voice, ...)
│       ├── pty/                  # `portable-pty` session & shell management
│       ├── preview/              # Axum loopback preview proxy
│       ├── mcp/                  # Loopback MCP server (`spacron-mcp`)
│       ├── lsp/                  # Language server bridge
│       ├── workspace/            # Project & workspace domain models
│       └── theme/                # Theme loader & registry
├── src/                          # React 19 + TypeScript renderer
│   ├── main.tsx
│   ├── App.tsx
│   ├── styles/                   # Global tokens, glass/wallpaper CSS, themes
│   └── lib/
│       ├── platform/             # Electron bridge wrapper & `@tauri-apps/*` shims
│       ├── components/           # Layout, terminal, editor, preview, explorer, orchestrator, bots, settings, ...
│       ├── stores/               # `storeCompat.ts` + `zustand/` stores
│       ├── services/             # Backend transport seam, structured chat, orchestrator, bots, voice, keychain
│       └── types/, utils/, react/, actions/
├── static/                       # Icons (`icon*.png`, `agent-icons/*.png`), fonts, wallpapers
├── website/                      # Next.js 15 marketing & download site
├── scripts/                      # ESM build, dev, and release scripts
├── electron-builder.yml
├── vite.config.js
├── tsconfig.json
└── package.json
```

---

## 6. Architecture Overview

### Communication Model

```text
┌────────────────────────────────────────────────────────────────┐
│  Electron Renderer (React 19 + TypeScript)                     │
│  Stores & Services ──► @tauri-apps/* shims ──► spacronBridge   │
└──────────────────────────────┬─────────────────────────────────┘
                               │ Electron IPC
┌──────────────────────────────▼─────────────────────────────────┐
│  Electron Main Process (`electron/main.ts`)                    │
│  DaemonSupervisor · BrowserManager · AgentCdpController        │
└──────────────────────────────┬─────────────────────────────────┘
                               │ Loopback HTTP/WS (Bearer token)
┌──────────────────────────────▼─────────────────────────────────┐
│  Local Rust Daemon (`spacron-daemon`)                          │
│  AppState: Workspace · PTY · LSP · ACP · Pi · Preview · MCP    │
└────────────────────────────────────────────────────────────────┘
```

- **Frontend shims:** Vite and TypeScript alias `@tauri-apps/*` imports to `src/lib/platform/shims/*`, which route cleanly through `window.spacronBridge` in Electron.
- **PTY Layer:** `portable-pty` runs ConPTY on Windows and POSIX `openpty` on macOS/Linux. Reader threads stream binary chunks over WebSocket to `BinaryChannelBatcher` (8 ms / 64 KB window) before writing to xterm.js.
- **Embedded Browser:** `ElectronBrowserHost.tsx` mounts real Chromium `<webview>` tabs driven by `BrowserManager.ts` and in-process `webContents.debugger` (`AgentCdpController.ts`).
- **Theme System:** JSON themes live in the config directory and apply CSS variables to `:root`, synced to Chromium tabs via `prefers-color-scheme` emulation.

---

## 7. Key Data Flows

### Opening a File

```text
User clicks file in FileExplorer
  → explorer store invokes "fs_read_file" via spacronBridge
  → Electron main forwards RPC to spacron-daemon over loopback HTTP
  → Rust: require_in_project() check → read file
  → returns file content to renderer → CodeMirror 6 renders file
```

### Creating a Terminal Session

```text
User opens terminal tab
  → pty-bridge.ts invokes "terminal_create" with channel IDs
  → Rust: validates shell → portable-pty spawns child process
  → reader thread streams binary chunks over daemon WS
  → Electron BinaryChannelBatcher batches bursts → IPC → xterm.js
```

### Agent Browser Action

```text
Agent calls MCP tool (e.g. browser_navigate / browser_snapshot)
  → spacron-mcp relays browser tool call to Electron main
  → AgentCdpController attaches in-process webContents.debugger (CDP 1.3)
  → navigates/inspects active <webview> tab (or headless view if hidden)
  → returns structured result to the agent
```

---

## 8. Troubleshooting

### Rust compile errors on first build

Make sure your Rust toolchain is up to date:

```bash
rustup update stable
```

On Windows, verify the MSVC toolchain is active:

```bash
rustup default stable-x86_64-pc-windows-msvc
```

### Local Whisper / `whisper-rs-sys` build fails in development

Use `npm run daemon:build` (which passes `--no-default-features`), or run `npm run dev:electron` which already builds the daemon without Whisper. For full release builds with local Whisper enabled on Windows, make sure CMake and the Visual Studio C++ Build Tools are installed.

### PTY sessions not working on Linux

Ensure a desktop session (`DISPLAY` or `WAYLAND_DISPLAY`) is available when launching Electron. PTY creation itself does not require a display, but interactive shells can behave differently if run headless without a TTY environment.

### TypeScript check fails

Run both type-checks before opening a PR:

```bash
npm run check
npm run check:electron
```

### Changes in `electron/` or `src-tauri/` did not take effect

Vite HMR only hot-reloads renderer files under `src/`. Restart `npm run dev:electron` after modifying Electron main/preload code or Rust daemon code.
