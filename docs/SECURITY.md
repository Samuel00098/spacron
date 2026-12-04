# Spacron Security Model

This document explains what Spacron can and cannot do on your system, how it isolates operations, what data it stores locally, and how the preview proxy is protected against abuse.

---

## Table of Contents

1. [Process Isolation & IPC Boundary](#1-process-isolation--ipc-boundary)
2. [File System Access](#2-file-system-access)
3. [Terminal Security Model](#3-terminal-security-model)
4. [Embedded Browser & Preview Proxy Security](#4-embedded-browser--preview-proxy-security)
5. [No Telemetry](#5-no-telemetry)
6. [Local Data Storage](#6-local-data-storage)
7. [Network Access](#7-network-access)
8. [Renderer Isolation & Custom Protocols](#8-renderer-isolation--custom-protocols)
9. [Remote Workspaces](#9-remote-workspaces)
10. [The MCP Server](#10-the-mcp-server)
11. [Auditing a Release](#11-auditing-a-release)

---

## 1. Process Isolation & IPC Boundary

Spacron runs as a **sandboxed Electron desktop shell** (`electron/`) backed by a local headless **Rust daemon** (`spacron-daemon`, built from `src-tauri/daemon/`).

### Renderer Sandboxing

The main window (`electron/main.ts`) runs the React renderer with:

- `contextIsolation: true`
- `nodeIntegration: false`
- `sandbox: true`

The renderer cannot access Node.js APIs or arbitrary OS APIs directly. All backend access passes through the narrow `window.spacronBridge` surface exposed by `electron/preload.ts` over Electron IPC (`spacron:rpc`, `spacron:event`, and typed channel streams).

### Daemon Authentication & Lifecycle

- **Per-launch 256-bit secret:** `electron/daemon/DaemonSupervisor.ts` generates a random 256-bit hex secret at startup and writes it to `spacron-daemon` on stdin line 1 (never via command-line arguments or world-readable files).
- **Bearer token never enters the renderer:** The renderer never receives the daemon's bearer token. Electron's main process holds the token, authenticates every loopback HTTP/WebSocket RPC call to `spacron-daemon`, and proxies allowlisted local media through the `spacron-asset://local/?path=...` protocol.
- **Orphan prevention:** Electron keeps `spacron-daemon`'s stdin open for the lifetime of the app; stdin EOF triggers `spacron_lib::shutdown_daemon` so the daemon exits cleanly if the Electron process crashes.
- **Explicit RPC registry:** Only commands annotated with `#[spacron_command]` and registered in `src-tauri/src/rpc/registry.rs` (`register_commands!`) are reachable over RPC. Each command independently validates its inputs before acting.

### Embedded Browser `<webview>` Hardening

Spacron hosts real Chromium `<webview>` tabs inside the workspace (`ElectronBrowserHost.tsx`). In `electron/main.ts`, `will-attach-webview` strips any preload script, forces `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, and `webSecurity: true`, and rejects initial URLs outside `http://`, `https://`, and `about:blank`.

Agent browsing uses Electron's in-process `webContents.debugger` (`electron/browser/AgentCdpController.ts`, CDP 1.3) rather than opening a `--remote-debugging-port` socket on localhost, and deliberately omits arbitrary unsafe code-eval tools.

---

## 2. File System Access

### Project Root Scoping

All file-system operations — `read_dir`, `read_file`, `write_file`, `create_file`, `create_dir`, `rename`, `delete`, `copy` — are **gated behind a path validation step** implemented in `commands/file_system.rs`:

```rust
fn require_in_project(path: &Path, state: &AppState) -> Result<(), String> {
    // ...
    if !projects.iter().any(|p| canonical.starts_with(&p.root_path)) {
        return Err("Access denied: path is outside any open project".to_string());
    }
    Ok(())
}
```

The resolved canonical path of every requested path must begin with the canonical root path of at least one open project. If no project is open, all file operations are rejected immediately.

### Path Traversal Protection

An existing path is canonicalized with `std::fs::canonicalize`, which resolves
symlinks and `..` against the real filesystem. The interesting case is a path
that does **not** exist yet — `create_file`, `write_file`, `rename` — where
`canonicalize` fails outright and cannot be relied on. Those are resolved
against the nearest existing ancestor and then normalized **lexically**: `..`
components are folded away with no filesystem access, and a `..` that would
climb above the path root is dropped rather than allowed to escape. Paths
beginning with `--`, which git and other tools could read as flags, are rejected.

### Symlink Handling

Confinement is re-checked against the links themselves, because a *dangling*
symlink is invisible to the checks above: `Path::exists` follows the link and
reports false, so the path takes the "new file" branch, reads as inside the
root, and the caller's `fs::write` or `create_dir_all` then follows the link and
lands outside it. Every component of a path is therefore walked with
`symlink_metadata` (which does not follow), and any link resolving outside the
project roots is rejected — up to a 16-hop chain limit. Intermediate components
matter as much as the final one, since `write_file` calls `create_dir_all` on the
parent and `create_dir_all` will happily materialize the target of a dangling
directory symlink.

When copying directories, symlinks are **skipped entirely**. Following a symlink during a copy could escape the project root (e.g., a symlink pointing to `/etc`).

### Error Message Redaction

IO error messages returned to the frontend have absolute path information removed:

```rust
fn redact_path(path: &str) -> String {
    let p = Path::new(path);
    p.file_name()
        .map(|n| format!("[redacted]/{}", n.to_string_lossy()))
        .unwrap_or_else(|| "[redacted]".to_string())
}
```

This prevents local directory structure from leaking through error messages displayed in the UI.

### File Size Limits

| Operation | Limit |
|---|---|
| Read file | 50 MB maximum |
| Write file (text) | 100 MB maximum |
| Write file (binary) | 100 MB maximum |
| Codebase search (per file) | 10 MB maximum (larger files skipped) |

---

## 3. Terminal Security Model

### Full Shell Access — by Design

The terminal provides a genuine PTY session running your configured shell (`bash`, `zsh`, `pwsh`, `cmd.exe`, etc.). **This is intentional** — Spacron is a developer tool, and the terminal is its most important surface. The shell process runs with the same permissions as the user who launched Spacron.

**What this means in practice:**
- The user can run any command the OS permits, including `sudo`, `rm -rf`, network tools, etc.
- Spacron does not attempt to sandbox or filter shell commands
- No command history or output is sent to any remote server

### Shell Selection

When a user specifies a shell program in Settings, the backend validates the program name against the list returned by `available_shells()`. Unrecognized shell programs are rejected with an error:

```
Unrecognized shell program: <name>. Available shells: pwsh, powershell, cmd.exe, ...
```

This prevents the frontend from passing arbitrary executable paths to the PTY spawner.

### PTY Cleanup

When a terminal session is closed or when the app window is closing, all PTY child processes are killed via `ChildKiller::kill()`. This prevents orphaned processes from persisting after Spacron exits. The `Drop` implementation on `PtySession` ensures cleanup even in error paths.

### Working Directory

Terminal sessions start in the current project root (if a project is open) or the OS default working directory. The working directory passed to the PTY is canonicalized and path-cleaned before use.

---

## 4. Embedded Browser & Preview Proxy Security

Spacron's primary in-app browser renders real Chromium `<webview>` tabs inside sandboxed Electron partitions (`persist:spacron-browser` for general Preview, separate isolated partitions for Bots and Standalone Chats, and ephemeral `spacron-sign-in-*` partitions for provider sign-in windows). Persistent site cookies are encrypted with a key stored in the OS keychain, and `will-attach-webview` enforces full web security with no preload bridge.

Where the local Axum preview proxy (`src-tauri/src/preview/`) is used, it listens on `127.0.0.1` only and is never exposed on a public interface.

### SSRF Protections

The proxy differentiates between two types of requests:

1. **Local dev server requests** — forwarded to `127.0.0.1:<target-port>` or `localhost:<target-port>`
2. **External URL requests** — triggered via `/proxy/{scheme}/{host}/path` or `?url=...` query params

For external URL requests, the following protections apply:

**Private IP blocking:** The proxy refuses to forward requests to private IP ranges:
- IPv4: `127.0.0.0/8` (loopback), `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` (RFC 1918), `169.254.0.0/16` (link-local)
- IPv6: loopback (`::1`), ULA (`fc00::/7`), link-local (`fe80::/10`), multicast, unspecified

```
HTTP/1.1 403 Forbidden
Access to private/internal resources is not allowed
```

**Restricted port blocking:** The proxy refuses to connect to ports associated with sensitive services:

| Port | Service |
|---|---|
| 22 | SSH |
| 23 | Telnet |
| 25 | SMTP |
| 53 | DNS |
| 110 | POP3 |
| 135 | RPC |
| 139 | NetBIOS |
| 143 | IMAP |
| 445 | SMB |
| 993 | IMAPS |
| 995 | POP3S |
| 2375 | Docker daemon (unauthenticated) |
| 3306 | MySQL |
| 3389 | RDP |
| 5432 | PostgreSQL |
| 6379 | Redis |
| 6443 | Kubernetes API |
| 8500 | Consul |
| 9090 | Prometheus |
| 27017 | MongoDB |

**Redirect following:** The proxy follows redirects but re-checks each redirected URL against the private-IP and restricted-port rules. A redirect that would land on a private resource is blocked mid-chain.

### CSP and Frame-Header Stripping

When proxying **external** URLs, the proxy strips the following response headers to allow the page to render in the Spacron iframe:
- `X-Frame-Options`
- `Content-Security-Policy`
- `Content-Security-Policy-Report-Only`

This stripping only happens for external URLs routed via the `/proxy/` path. Local dev server responses have their headers passed through unchanged (except for headers that break chunked streaming).

### WebSocket Proxy

WebSocket connections are only proxied for local dev server traffic (not external URLs). Origin validation is enforced:

```rust
let ws_origin_valid = parts.headers.get("origin")
    .and_then(|v| v.to_str().ok())
    .map(|o| {
        o == "null" || o == "http://127.0.0.1" || o.starts_with("http://127.0.0.1:")
        || o == "http://localhost" || o.starts_with("http://localhost:")
    })
    .unwrap_or(false);
```

Only connections originating from `127.0.0.1` or `localhost` are accepted.

### Inspector Script Injection

The inspector script injected into HTML responses:
- Posts messages to `window.parent` only via `parent.postMessage(...)` targeting `window.location.origin` — it cannot communicate with arbitrary origins
- Never reads or modifies files
- Never makes network requests of its own
- Captures and forwards only console output and click-selection data to the Spacron UI
- Sanitizes values before JSON serialization to avoid prototype pollution

The injected script is idempotent: if it detects it has already been injected (by checking for its own marker), it does not inject again.

### Proxy Request Body Limit

Incoming request bodies are capped at **10 MB** before being forwarded. Larger bodies receive a `400 Bad Request` response.

### Proxy TLS

The reqwest client used by the proxy does **not** use `danger_accept_invalid_certs` for loopback destinations — that option is explicitly set to `false`. Connections to local servers (which typically serve over plain HTTP) are made over plain HTTP.

---

## 5. No Telemetry

Spacron collects **no telemetry, analytics, or crash reports**, and has no
account system. Nothing is sent anywhere to describe how you use the app.

That is a narrower claim than "makes no network connections", and the difference
matters, so every outbound call the app can make is listed below. All of them are
either explicitly triggered by you or gated on a feature you turned on; none of
them carries usage data.

**Always available, no credential required**

- Your own dev server, via the preview proxy, and external URLs you type into the preview URL bar.
- `git fetch` / `push` / `pull`, delegated to the system `git` binary rather than Spacron's network stack.
- `preview_open_in_browser` — hands a URL to the OS shell opener; your browser makes the request.
- **Update checks** against `Samuel00098/spacron-releases` via `electron-updater` (`electron/native/updater.ts`). Release workflows also sign bridge artifacts for legacy Tauri installs.
- **MCP Registry discovery** — periodic reads of the public MCP Registry when browsing or refreshing Discover in Settings → MCP.
- **Agent logo lookups** (jsDelivr / a favicon service) the first time an unknown agent CLI is shown, cached afterwards.

**Only when you configure them**

- **AI providers** — OpenRouter, OpenAI, Anthropic, Google, Groq, xAI, or a local Ollama/LM Studio endpoint. Requests go out only when you use a feature that needs one (voice transcription, commit messages, the orchestrator), and only to the provider whose key you supplied. Keys live in the OS keychain and are never written to disk in the clear.
- **GitHub** — OAuth device flow and API calls for the source-control panel. The token lives in the OS keychain and is never returned to the frontend.
- **Usage meters** — each agent CLI's own quota endpoint, for the providers you have signed into.
- **ONNX Runtime download** — fetched from Microsoft's official release, once, if you enable offline Parakeet speech-to-text.

**Servers Spacron itself can run**

These listen for connections rather than making them. All three are covered in
their own sections below:

- The **preview proxy** — loopback only.
- The **MCP server** — loopback only, token-gated, and refuses any request carrying an `Origin` header.
- The **remote-workspace server** (`spacron-server`) — the one component that deliberately binds `0.0.0.0`, because its whole purpose is to be reached from your desktop. It is a separate binary you deploy to a box you own, it requires a pre-shared token, and it is **not** running unless you started it. See [Remote workspaces](#9-remote-workspaces).

---

## 6. Local Data Storage

### Configuration Directory

App configuration is stored in the platform-standard config directory:

| Platform | Path |
|---|---|
| Windows | `%APPDATA%\spacron\` |
| macOS | `~/Library/Application Support/spacron/` |
| Linux | `~/.config/spacron/` |

The config directory is created on first launch. Contents include custom theme JSON files and saved app state.

### Renderer Storage (`localStorage` & Electron `userData`)

User settings, workspace state, and layout preferences are stored in the renderer's `localStorage` inside Electron's `userData` directory:

| Platform | Path |
|---|---|
| Windows | `%APPDATA%\Spacron\` |
| macOS | `~/Library/Application Support/Spacron/` |
| Linux | `~/.config/Spacron/` |

**What is stored in localStorage:**
- All settings values (font, tab size, shortcuts, zoom, etc.)
- Workspace list and active workspace ID
- Layout state (sidebar width, active view, split mode)
- Editor open files and cursor positions (per project)
- Terminal command history (last 100 entries)
- Preview proxy state (target port, current URL)
- File explorer expanded paths

### No Cloud Sync

None of the above data leaves your machine. There is no account system, no sync service, and no remote backup.

---

## 7. Network Access

Section 5 lists every destination. This section covers the two controls that
apply to outbound requests regardless of destination.

### SSRF Guards on the HTTP Client

The HTTP client behind `http_send_request` (the HTTP Client panel, and the
provider calls) refuses **link-local and cloud-metadata** addresses — most
importantly `169.254.169.254`, the endpoint that hands out cloud instance
credentials, along with its IPv4-mapped IPv6 form and the well-known metadata
hostnames. The check is DNS-aware: a hostname is resolved and rejected if *any*
resolved address is in a blocked range, closing the "attacker-controlled DNS name
→ 169.254.169.254" bypass that a literal-only check misses. The same check runs
again on every redirect hop, so a redirect cannot smuggle a request somewhere the
original URL could not reach.

Loopback and RFC 1918 private ranges are deliberately **allowed** here — reaching
your own dev server, a container, or a service on your LAN is the ordinary use of
a developer HTTP client, and blocking it would break the panel's main purpose.
The preview proxy, which handles untrusted remote content rather than requests you
typed, applies the stricter private-IP policy described in section 4.

### Browser Handoff

`preview_open_in_browser` parses the URL and requires an `http` or `https` scheme
before passing it to the OS shell opener. `file://`, `javascript:` and every other
scheme are rejected.

---

## 8. Renderer Isolation & Custom Protocols

Packaged builds serve the React bundle over the custom `spacron-app://app/` scheme registered as a privileged secure origin in `electron/main.ts`, rather than `file://`. Local media assets (wallpapers, generated images, attached screenshots) are served through `spacron-asset://local/?path=...`, which proxies to `spacron-daemon`'s `/asset` endpoint with path allowlisting and without exposing the daemon bearer token to renderer JavaScript.

Key boundary rules:

- **No Node integration in any renderer or webview.** Both the main shell window and every `<webview>` guest run with `sandbox: true`, `contextIsolation: true`, and `nodeIntegration: false`.
- **Untrusted web pages stay in guest `<webview>` partitions.** External sites and local dev previews never execute inside the privileged shell origin and have no access to `window.spacronBridge`.
- **Navigation and popup guards.** `setWindowOpenHandler` and `will-navigate` in `electron/main.ts` prevent the shell window itself from navigating away to remote origins, routing external `http(s)` links to the in-app Preview pane instead.
- **Remote workspaces stay behind the Rust relay.** Remote `spacron-server` connections (including `wss://`) are handled in Rust rather than letting renderer code connect directly to arbitrary remote sockets.
- **Page translation locks down agent tools.** When translating untrusted web page text inside Preview, the chosen agent is invoked with its tools disabled.

---

## 9. Remote Workspaces

`spacron-server` is a separate binary that runs the PTY core on a machine you
own and serves it over a WebSocket, so the desktop app can attach terminals that
execute there. It is not part of the app process and does not run unless you
deploy and start it.

### Authentication

Every connection presents a pre-shared token as a WebSocket subprotocol offer
(`token.<TOKEN>`) rather than a `?token=` query parameter, which would land in
proxy logs and shell history. The comparison is constant-time. Language-server
connections, which CodeMirror can only open by URL, use a **single-use ephemeral
token** minted over the already-authenticated main socket and expiring in 30
seconds — the pre-shared secret never reaches a URL. The launch parameters are
fixed at mint time, so a socket client cannot inject a command of its own.

### Confinement

The server is started with a `--workspace` root and every file operation is
confined to it by the same code path the desktop app uses (section 2) — the only
difference is that the root set is that single directory instead of your open
projects.

### Transport — read this before exposing a server

The server binds `0.0.0.0` and defaults to **plaintext `ws://`**. The token
authenticates but does not encrypt, and a token that reaches an eavesdropper is
shell access on that box.

- **Behind Tailscale, a VPN, or an SSH tunnel**, plaintext is fine — the tunnel
  provides the encryption. This is the intended setup and what the in-app deploy
  wizard tells you to use.
- **On a public network, it is not.** Start the server with `--cert <pem>
  --key <pem>` to serve `wss://` and save the remote with a `wss://` URL.

The server prints a warning on startup whenever it is running in plaintext mode,
and the deploy wizard says the same thing at the point where you decide.

Certificates are verified against the **OS trust store**, so a private CA you
install on the client machine works alongside public ones — the ordinary "trust
my own server" flow for a box you control. TLS handshakes are bounded at ten
seconds so idle sockets cannot accumulate.

### Tokens at rest

A deployed server's token is generated on your machine, not the remote, written
there into a file created under `umask 077`, and carried by an install script
that deletes itself once it has run. On the client it goes into the **OS
keychain**; the saved-connection list in `localStorage` is persisted with the
token stripped out, and any plaintext token left behind by a pre-1.0 build is
migrated into the keychain and removed on startup.

---

## 10. The MCP Server

Spacron can expose an MCP server on loopback so agent CLIs can drive it. Two
independent gates gate every request:

1. **No `Origin` header.** MCP CLI clients never send one; browsers always do.
   Rejecting any request that carries one is what defeats DNS rebinding, where a
   hostile page re-resolves its own domain to `127.0.0.1` to become same-origin
   with the server.
2. **A matching token**, from `?token=` (for SSE, which cannot set headers) or
   `Authorization: Bearer`, compared in constant time. This is what stops a local
   process that can reach the port but cannot read your config — another account
   on a shared machine.

The token is persisted under the config directory and created **owner-only**
(`0o600` on Unix; on Windows the config directory's DACL is already scoped to
your profile). A token file left world-readable by a pre-1.0 build is tightened
in place on first read.

There is deliberately **no "write raw bytes to a PTY" tool.** Every tool that
puts text into an agent goes through the delivery path that submits it, because
a raw write lands unsubmitted in a TUI's composer.

---

## 11. Auditing a Release

Everything in this section runs in CI on every push and pull request (the
`security` job in `.github/workflows/build.yml`), so the normal case is that it
is already green before a release. The commands are here so they can be run
locally, and so the parts that CI *cannot* check have somewhere to live.

### Automated — enforced by CI

| Check | Command | Fails on |
|---|---|---|
| JS/TS dependencies | `npm audit --omit=dev --audit-level=high` | any high/critical advisory in shipped deps |
| Rust dependencies | `cargo audit --deny warnings` (from `src-tauri/`) | any advisory — vulnerability, unmaintained, unsound, or yanked |
| Licences & crate bans | `cargo deny check` (from `src-tauri/`) | a copyleft licence, an unknown licence, or a crate from an unvetted source |
| Types | `npm run check`, `npm run check:electron` | — |
| Tests | `npm test`, `cargo test` | — |

`cargo audit` runs with `--deny warnings` rather than the default, so a crate
merely going unmaintained trips the build. Any already-triaged transitive
exceptions live in `src-tauri/.cargo/audit.toml`, each with the reason it cannot
be fixed from here. **An advisory is only allowed onto that list if it is
reached transitively and no available version bump resolves it** — anything we
depend on directly gets migrated instead.

`cargo deny check` enforces licence and crate-source hygiene (`src-tauri/deny.toml`)
so copyleft or unvetted dependencies do not enter the binary accidentally.

### Manual — the parts tooling cannot answer

Run these when the surface they cover has changed, and at minimum before a
release that touches `electron/` or `src-tauri/`.

1. **The RPC boundary.** `src-tauri/src/rpc/registry.rs` (`register_commands!`)
   exposes every `#[spacron_command]` callable from the Electron shell. For each
   one added or changed since the last release, ask: *if the renderer were fully
   attacker-controlled, what does this let it do?* Pay closest attention to
   commands that take a path or spawn a process — `file_system`, `workspace`,
   `terminal`/`pty`, `remote_deploy`, `github`, `mcp`. Any new command taking a
   path must go through `require_in_project` (section 2).

2. **Electron preload & `<webview>` boundary.** Audit `electron/preload.ts` and
   `electron/main.ts` (`webPreferences`, `will-attach-webview`, `will-navigate`,
   `setWindowOpenHandler`, `spacron-asset://` allowlist). Confirm the daemon
   bearer token never leaks to the renderer and `<webview>` guests never receive
   a preload script or disabled web security.

3. **Local listeners.** The app binds several loopback sockets — the daemon
   RPC/WS server, the MCP server, the LSP bridge, the preview proxy, the remote
   relay, and the mobile stream. Each one needs all three of: bound to
   `127.0.0.1` (never `0.0.0.0`), authenticated, and rejecting requests that
   carry an `Origin` header (section 10).

4. **Secrets.** API keys, the GitHub token, persistent browser encryption keys,
   and remote-workspace tokens belong in the OS keychain, with no plaintext
   fallback path. Check that no new error string or log line carries a token —
   errors returned to the frontend are rendered in the UI.

5. **The update channel.** Confirm `RELEASE_TOKEN` (and the bridge
   `TAURI_SIGNING_PRIVATE_KEY`) exist only as GitHub Actions secrets, that
   `RELEASE_TOKEN` is fine-grained and scoped to `spacron-releases` alone, and
   that the repo still requires review on `main`.

6. **Secret history.** `gitleaks detect` over the full history, plus
   `gitleaks detect --no-git` on the working tree. Not in CI because it needs the
   full clone; worth a run whenever the release process changes.

### Known accepted risks

- **Unsigned installers (current phase).** macOS builds are ad-hoc signed and
  Windows/Linux installers are not yet commercial-certificate signed; users may
  need to approve first launch on macOS.
- **Computer Use (opt-in).** When explicitly enabled for desktop-operator agents
  or bots, each desktop-control session requires a blocking user grant dialog
  and can be revoked immediately with the global stop shortcut.
