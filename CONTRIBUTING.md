# Contributing to Spacron

Thanks for taking the time to contribute! Whether it's a bug report, a feature idea, or a pull request — all contributions are welcome.

## Reporting bugs

Open an issue and include:
- What you were doing when the bug happened
- What you expected vs what actually happened
- Your OS and Spacron version
- Any error messages or screenshots

## Suggesting features

Open an issue with the `enhancement` label. Describe the problem you're trying to solve, not just the solution — it helps a lot with discussion.

## Pull requests

1. Fork the repo and create a branch from `main`
2. Make your changes
3. Make sure `npm run check` and `npm run check:electron` pass (TypeScript type-checks)
4. Make sure `npm test` (Vitest) and `cargo test` (from `src-tauri/`) pass
5. Open a pull request with a clear description of what you changed and why

### Dev setup

**Prerequisites:** Node.js 22+, npm, stable Rust, Git, and the native C/C++ build tools for your platform:
- **Windows:** Visual Studio C++ Build Tools (MSVC)
- **macOS:** Xcode Command Line Tools (`xcode-select --install`)
- **Linux (Ubuntu/Debian):** `cmake`, `libclang-dev`, `libdbus-1-dev`, `pkg-config`, `build-essential`

```bash
git clone https://github.com/Samuel00098/spacron.git
cd spacron
npm ci
npm run dev:electron
```

`npm run dev:electron` compiles the local Rust daemon (`spacron-daemon` without optional local Whisper), builds the Electron entry points, starts Vite, and launches the desktop app.

### Project structure

```text
electron/                 # Electron main process, preload bridge, browser/CDP, daemon supervisor
src/                      # React 19 + TypeScript frontend
src/lib/components/       # UI components (workspace, terminal, editor, preview, bots, settings, ...)
src/lib/stores/           # Zustand + storeCompat stores (app state)
src/lib/services/         # Frontend services (structured-chat, orchestrator, bots, voice, keychain, ...)
src-tauri/                # Rust workspace (`spacron-daemon`, `spacron-server`, `spacron-open`)
src-tauri/src/commands/   # All `#[spacron_command]` daemon RPC handlers
src-tauri/src/rpc/        # RPC router and command registry
website/                  # Next.js marketing & download site
```

## Code style

- Rust: standard `rustfmt` formatting (`cargo fmt`)
- TypeScript/React: Prettier defaults
- Keep commits focused — one logical change per commit

## License

Spacron is licensed under the [MIT License](LICENSE). By contributing, you agree that your contributions are licensed under the same terms.
