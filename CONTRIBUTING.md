# Contributing to Spacron

Thanks for taking the time to contribute! Whether it's a bug report, a feature idea, or a pull request — all contributions are welcome.

## Find a contribution

- Browse [open issues](https://github.com/Samuel00098/spacron/issues?q=is%3Aissue+is%3Aopen) and the [good first issue list](https://github.com/Samuel00098/spacron/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
- New contributors can start by testing installers on their operating system, improving documentation, reproducing an existing bug or adding a small regression test.
- If no suitable issue is available, open a proposal or comment on the relevant issue before starting a large change. Check for existing work so contributors don't duplicate one another's efforts.

## Your first test

After [setting up from source](#dev-setup), run one of these commands from the repository root. You can run these tests after `npm ci` without launching Electron or signing into an agent.

| Area | Command | What to investigate |
| --- | --- | --- |
| Thread picker | `npx vitest run ThreadLinks.test.tsx` | Keyboard selection, attachment and sending a question |
| Agent Arena | `npx vitest run src/lib/stores/agentArena.test.ts` | How a run starts and how setup failures are handled |
| Chat links | `npx vitest run src/lib/services/structured-chat/thread-links.test.ts` | How links between conversations are represented |

For a regression fix, add a test beside the existing tests, reproduce the failure, then rerun the same command after the fix. Include the command and outcome in your pull request.

Prefer to test a release? Follow the [desktop smoke test](docs/desktop-smoke-test.md) and share your platform and results on [issue #13](https://github.com/Samuel00098/spacron/issues/13). For Android documentation, see [issue #12](https://github.com/Samuel00098/spacron/issues/12).

## Reporting bugs

Open an issue and include:
- What you were doing when the bug happened
- What you expected vs what actually happened
- Your OS, CPU architecture and Spacron version
- Agent/provider and mode (terminal or structured chat), if relevant
- Any relevant error messages or screenshots with tokens, keys, personal paths and private project content removed

For potential vulnerabilities, follow the [security reporting instructions](SECURITY.md).

## Suggesting features

Open an issue with the `enhancement` label. Describe the problem you're trying to solve, not just the solution — it helps a lot with discussion.

## Pull requests

1. Fork the repo and create a branch from `main`
2. Make your changes
3. Make sure `npm run check` and `npm run check:electron` pass (TypeScript type-checks)
4. Make sure `npm test` (Vitest) and `cargo test` (from `src-tauri/`) pass
5. Open a pull request with a clear description of what you changed and why
6. Link the relevant issue, describe how you verified the change, and include screenshots for visible UI changes when helpful. State any tests you could not run.

For documentation-only changes, verify links, commands and factual claims; full application test runs may not be necessary. Keep changes scoped to the problem you are solving.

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
