# Spacron

Spacron is a desktop workspace for building software with AI coding agents. Open a project to get a terminal, code editor, Git tools, and a Chromium browser in one window. Run agents alongside your own work, review their changes, or start a chat without opening a project.

The app uses Electron for the desktop shell and browser, React and TypeScript for the interface, and a local Rust daemon for backend services such as terminals and agent sessions.

## Download

Get Spacron from the [official website](https://spacron.app) or the [latest GitHub release](https://github.com/Samuel00098/spacron-releases/releases/latest). The dedicated [spacron-releases repository](https://github.com/Samuel00098/spacron-releases/releases) hosts current installers. The source repository’s older Soryq releases are historical.

| Platform | Installer                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Windows  | Run the x64 or ARM64 Setup.exe for your machine. If you installed an earlier version via MSI, uninstall it before running Setup.exe. |
| macOS    | Open the Apple Silicon (ARM64) DMG and drag Spacron into Applications. macOS may ask you to approve the app on first launch.         |
| Linux    | Choose an x64 or ARM64 AppImage, DEB, or RPM. For AppImage, make the downloaded file executable before opening it.                   |

See the [changelog](CHANGELOG.md) for release notes and upgrade details.

## Start with a project

1. Choose **Open Project** to open an existing folder or **Create Project** to start a new one.
2. Use the file explorer and editor to browse, search, and edit code. Open a terminal to run your usual shell commands, development server, or tests.
3. Open **Browser** and enter the URL printed by your development server. Use the viewport controls to check responsive layouts, or use **Design Mode** to inspect an element and capture context for a change.
4. Use **Source Control** to inspect diffs, stage changes, commit, and push. Open **Tasks** for the project board and connected issue and pull request views.

The workspace supports split and focus layouts, and minimized panels can be reopened from the workspace dock. The command palette searches views and actions.

## Work with agents

- **Project agents** run from the workspace. Use **Spawn Agent** to launch a supported coding CLI such as Claude Code, Codex, Cursor, or OpenCode. Terminal view exposes the CLI directly. Chat view gives supported agents a conversation interface with streamed replies and attachments.
- **Git worktrees** let an agent work on a separate checkout and branch. Choose **Main repo** for the shared checkout or **Isolated worktree** for separate files. Review the agent’s diff in **Sessions**, then use **Bring in** to stage its changes in your main checkout for testing and commit. [Worktree guide](docs/local-agent-worktrees.md)
- **Standalone chats** work without a project open. They have their own browser pane, and linked files can open beside the conversation.
- **Bots and automations** handle recurring work. Manage project schedules in **Settings → Automations** or use **Bots** for work outside a project. Local bots have a dedicated browser pane.
- **Agent browsing and notifications** can be configured in Settings. A project agent can browse in the right sidebar or in the background. The **Inbox** keeps completion, failure, and input requests so you can return to them later. [Agent browser guide](docs/agent-browser.md)

### Sign in to an agent

1. Install the coding agent’s CLI and open a project in Spacron.
2. Open **Settings → AI Providers → Accounts**. Choose **Sign in** for the system default account or **Add account** for a separate account, where available.
3. Complete the provider’s login in the agent terminal or the browser it opens. For a named Cursor account, enter that account’s API key. Return to **Accounts** to select the account for future launches.

Each user signs in with their own provider account. Agent credentials are stored locally outside the project repository. **Settings → AI Providers** also manages keys used by Spacron’s built-in AI features, and **Settings → MCP &amp; plugins** manages agent tools. The terminal, editor, browser, and local Git tools are available without an AI connection.

## Other workspace tools

| Tool                                       | What you can do                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| HTTP Client, Database Explorer, Containers | Send HTTP requests, inspect SQLite databases, and manage Docker containers.                                                    |
| Dev Toolbox, Environment Manager, Sketch   | Work with developer utilities, manage environment files, and sketch ideas on a canvas.                                         |
| Mobile                                     | View and interact with Android devices and emulators or an iOS Simulator on macOS, with the relevant platform tools installed. |
| Remote Workspace                           | Connect to a machine you manage for remote files, terminals, and agents.                                                       |
| Voice and Generations                      | Set up dictation voice in Settings. Generate images and video with a supported provider.                                       |
| Usage                                      | Review supported agents’ token usage and costs, and use Token Doctor to investigate expensive sessions.                        |

## Keyboard shortcuts

Customize these defaults in **Settings → Shortcuts**. On macOS, the app displays the platform equivalents.

| Action                        | Default         |
| ----------------------------- | --------------- |
| Command Palette               | Ctrl+Shift+P    |
| Open Project / Create Project | Ctrl+O / Ctrl+N |
| Open Settings                 | Ctrl+,          |
| Toggle Browser                | Ctrl+Shift+V    |
| Toggle Tasks                  | Ctrl+Shift+T    |
| Spawn Agent                   | Ctrl+Shift+A    |
| Open Sessions                 | Ctrl+Shift+G    |
| Toggle Terminal / Chat View   | Ctrl+Shift+J    |
| Dictate                       | Ctrl+Shift+M    |

## Develop from source

Use Node.js 22, npm, stable Rust, Git, and the native build tools for your OS. On Windows, install the Visual Studio C++ build tools. On macOS, install the Xcode Command Line Tools. On Ubuntu, the release workflow installs CMake, libclang, libdbus development headers, and pkg-config.

```sh
git clone https://github.com/Samuel00098/spacron.git
cd spacron
npm ci
npm run dev:electron
```

The dev command builds the Rust daemon and Electron entry points, starts Vite, and opens the desktop app. The development daemon builds without the optional local Whisper feature.

```sh
npm run check
npm run check:electron
npm test
```

The frontend lives in [src/](src/), the desktop shell in [electron/](electron/), and the Rust workspace in [src-tauri/](src-tauri/). See [package.json](package.json) for available scripts, [electron-builder.yml](electron-builder.yml) for packaging, and the [release workflow](.github/workflows/release.yml) for platform dependencies and release targets.

## License

Spacron is licensed under the [MIT License](LICENSE). Copyright © 2026 Samuel Solesi.
