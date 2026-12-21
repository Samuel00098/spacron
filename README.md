# Spacron

**Run coding agents side by side in a local-first desktop workspace.**

Give Codex and Claude Code separate Git worktrees, compare their changes, and bring the edits you want into your project. Spacron combines a terminal, editor, Git tools and Chromium browser in one window.

[Download Spacron](https://github.com/Samuel00098/spacron-releases/releases/latest) · [Website](https://www.spacron.app) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

[![Latest desktop release](https://img.shields.io/github/v/release/Samuel00098/spacron-releases)](https://github.com/Samuel00098/spacron-releases/releases/latest)
[![Build status](https://github.com/Samuel00098/spacron/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/Samuel00098/spacron/actions/workflows/build.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[![Agent Arena showing three working previews of the same car detailing website brief](docs/workspace-preview.jpg)](https://www.spacron.app)

[Watch the desktop walkthrough on the Spacron website](https://www.spacron.app), or [open the walkthrough video in this repository](website/public/spacron-walkthrough.mp4).

## Try Agent Arena

Open **Agent Arena**, choose two available agents and give them the same small task. Each agent may incur usage charges with its provider. Try this prompt in a fresh workspace.

> Build a single index.html for a local bike repair shop. Include opening hours, three repair prices and a click-to-call link. Use inline CSS and no external assets.

Compare the previews at phone width. Can you read all three prices and reach the call link without horizontal scrolling? Open each chat to see how the agent approached the task.

## What you can do

| Feature | What it enables |
| --- | --- |
| **Multi-agent workspace** | Launch supported coding CLIs in terminal or structured chat views, switch between providers and run agents alongside your own work. |
| **Git worktrees and change review** | Give an agent a separate checkout and branch, inspect diffs in Sessions and selectively bring changes back into your main workspace. |
| **Embedded Chromium browser** | Preview local web apps, test responsive layouts and capture element context in Design Mode. |
| **Agent Arena** | Compare responses and generated outputs from supported agents or models side by side, with independent identity reveal. |
| **Bots and automations** | Schedule recurring tasks, run agents outside projects and review results in the Inbox. |
| **Android companion** | Pair with your desktop, follow agent conversations, receive alerts and view Arena runs and supported previews from your phone. |

**Bring your own agent account.** Spacron does not require you to replace your existing coding agent. Install the CLI of your choice and sign in using your own provider account. Provider subscriptions, credentials and usage charges are managed separately. Local terminal, editor, browser and Git tools work without an AI connection.

## Download

The current installers are published in the dedicated [Spacron Releases repository](https://github.com/Samuel00098/spacron-releases/releases). Choose your platform from the [latest release](https://github.com/Samuel00098/spacron-releases/releases/latest).

| Platform | Installer |
| --- | --- |
| Windows | Run the x64 or ARM64 Setup.exe for your machine. If you installed an earlier version via MSI, uninstall it before running Setup.exe. |
| macOS | Open the Apple Silicon (ARM64) DMG and drag Spacron into Applications. macOS may ask you to approve the app on first launch. |
| Linux | Choose an x64 or ARM64 AppImage, DEB or RPM. For AppImage, make the downloaded file executable before opening it. |
| Android | Install the companion APK from the release assets and pair it with Spacron desktop; it is not a replacement for the desktop workspace. |

Read the [changelog](CHANGELOG.md) before upgrading. The older Soryq releases in the source repository are historical.

<details>
<summary>Android companion sample screens</summary>

<p>
  <img src="docs/mobile-sample-conversation.png" alt="Sample conversation in the Android companion" width="220" />
  <img src="docs/mobile-usage-preview.png" alt="Simulated provider usage preview in the Android companion" width="220" />
</p>

These images show the sample conversation and simulated usage preview, not live user or usage statistics.

</details>

## Get started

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

<details>
<summary>Keyboard shortcuts</summary>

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

</details>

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

## Documentation

- [Build and troubleshoot from source](docs/BUILDING.md)
- [Desktop installer smoke test](docs/desktop-smoke-test.md)
- [Android companion quickstart](docs/android-companion-quickstart.md)
- [Architecture overview](ARCHITECTURE.md)
- [Agent worktree workflow](docs/local-agent-worktrees.md)
- [Agent browser guide](docs/agent-browser.md)
- [Remote workspaces](docs/remote-workspace.md)
- [Security model](docs/SECURITY.md)
- [Report a security concern](SECURITY.md)

## Contribute

[Roadmap](ROADMAP.md) · [Discussions](https://github.com/Samuel00098/spacron/discussions) · [Code of Conduct](CODE_OF_CONDUCT.md)

Spacron welcomes useful contributions from developers and testers at any experience level.

**First contribution?** [Try a desktop smoke test](docs/desktop-smoke-test.md) with a released installer, or [run a focused test from source](CONTRIBUTING.md#your-first-test). Neither requires a paid agent account.

- Try a released build and [report an issue](https://github.com/Samuel00098/spacron/issues/new/choose) with your platform, version and reproduction steps.
- Find a [good first issue](https://github.com/Samuel00098/spacron/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
- Improve documentation, add focused regression tests or propose a small fix.
- For larger feature changes, start with an issue so we can agree on scope before implementation.

Read the [contribution guide](CONTRIBUTING.md) before opening a pull request. If you encounter a potential vulnerability, avoid posting exploit details or secrets in a public issue.

## License

Spacron's source is released under the [MIT License](LICENSE). Copyright © 2026 Samuel Solesi.
