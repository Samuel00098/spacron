# Desktop installer smoke test

Use a [published installer](https://github.com/Samuel00098/spacron-releases/releases/latest) and a disposable empty folder. This checklist verifies a released desktop package end-to-end without compiling from source, signing in to a paid AI provider, or opening a private repository.

> **Already use Spacron on this computer?** Save your work and stop running agents first, or use a spare machine or virtual machine. On Windows, `Setup.exe` replaces the installed version, so record the run as an upgrade.

## 1. Pick the official release asset

Download the installer for your OS and CPU architecture from the [latest release](https://github.com/Samuel00098/spacron-releases/releases/latest):

| Platform | Architecture | Official asset pattern |
| --- | --- | --- |
| Windows | x64 | `Spacron-Setup-<version>-x64.exe` |
| Windows | ARM64 | `Spacron-Setup-<version>-arm64.exe` |
| macOS | Apple Silicon (ARM64) | `Spacron-<version>-arm64.dmg` |
| Linux | x64 | `Spacron-<version>-linux-x86_64.AppImage`, `Spacron-<version>-linux-amd64.deb`, or `Spacron-<version>-linux-x86_64.rpm` |
| Linux | ARM64 | `Spacron-<version>-linux-arm64.AppImage`, `Spacron-<version>-linux-arm64.deb`, or `Spacron-<version>-linux-aarch64.rpm` |

Ignore the `.sig`, `.blockmap`, `.yml`, `.json`, `.zip`, `.tar.gz` and `spacron-server-*` files. They are not desktop installers.

Install the file you downloaded:

- **Windows:** run `Setup.exe` and follow the prompts. Uninstall any older MSI build first.
- **macOS:** open the DMG and drag Spacron into Applications.
- **Linux AppImage:** run `chmod +x <file>`, then `./<file>`.
- **Linux DEB:** run `sudo apt install ./<file>`.
- **Linux RPM:** run `sudo dnf install ./<file>`, or your distribution's equivalent.

## 2. Run the checklist

| Step | Action | Expected result |
| --- | --- | --- |
| Download & install | Record the release tag, exact installer filename, OS version, and CPU architecture. Install Spacron as described above. | Installation completes without error. If the OS gatekeeper or SmartScreen blocks installation, record the exact prompt and whether approving it succeeds. |
| Launch | Open the installed Spacron app. | The main desktop window opens cleanly with no crash or blank screen. |
| Open disposable project | Create an empty folder named `spacron-smoke` (outside any private repo) and choose **Open Project** (`Ctrl+O` / `Cmd+O`). | The folder opens and the file explorer lists the workspace. |
| Edit & save | Create `index.html` with `<h1>Hello from Spacron</h1>` and save it. Close and reopen the file. | The saved text is intact. |
| Terminal | Open the project terminal (`` Ctrl+` `` on Windows/Linux). Run `type index.html` on Windows or `cat index.html` on macOS/Linux. | The terminal opens a working shell in `spacron-smoke` and prints `<h1>Hello from Spacron</h1>`. |
| Preview a local page | In the same terminal, start a small local server: `python -m http.server 4173 --bind 127.0.0.1` on Windows, or the same command with `python3` on macOS/Linux. This needs Python; if you do not have it, use any local web server and note which one. Open **Browser** (`Ctrl+Shift+V` / `Cmd+Shift+V`) and navigate to `http://127.0.0.1:4173`. | The embedded Chromium browser renders `Hello from Spacron`. Stop the server with `Ctrl+C` when done. |
| Restart | Quit Spacron completely, launch it again, and reopen `spacron-smoke`. | The workspace opens cleanly and `index.html` still contains the saved text. |

## 3. Platform verification status

Each package format is tracked separately. Mark a row **Passed** only after someone completes every step above with that exact published installer, and record the release, OS version and a link to the result. Use **Failed** with a link to the bug if a step fails. One passing row says nothing about the others.

| OS | Architecture | Package | Status | Release | OS version | Result |
| --- | --- | --- | --- | --- | --- | --- |
| Windows | x64 | Setup.exe | Partial | 6.0.10 | Windows 11 Pro 10.0.26300 | [Installed app passed](#windows-x64-run), installer wizard untested |
| Windows | x64 | Setup.exe | Partial | 6.0.12 | Windows 11 Pro 10.0.26300 | [Upgrade files verified](#windows-x64-upgrade), wizard and app checklist untested |
| Windows | ARM64 | Setup.exe | Untested | — | — | — |
| macOS | Apple Silicon (ARM64) | DMG | Untested | — | — | — |
| Linux | x64 | AppImage | Untested | — | — | — |
| Linux | x64 | DEB | Untested | — | — | — |
| Linux | x64 | RPM | Untested | — | — | — |
| Linux | ARM64 | AppImage | Untested | — | — | — |
| Linux | ARM64 | DEB | Untested | — | — | — |
| Linux | ARM64 | RPM | Untested | — | — | — |

### Windows x64 run

On 2026-12-27, the cached [v6.0.10](https://github.com/Samuel00098/spacron-releases/releases/tag/v6.0.10) installer `Spacron-Setup-6.0.10-x64.exe` matched the release SHA-256. Windows reported no Authenticode signature. The installed executable, application archive and desktop daemon matched the files extracted from that installer byte for byte.

Using a separate profile on Windows 11 Pro x64 (10.0.26300), the installed app launched, opened a disposable `spacron-smoke` project and wrote and read back `index.html`. Its terminal printed the expected HTML with `type index.html`. The embedded browser rendered **Hello from Spacron** from a Python server on `127.0.0.1:4173`. After quitting and relaunching, the same project reopened and the saved file matched.

This run drove the installed app through its desktop bridge. The installer wizard, OS prompts, keyboard shortcuts and manual editor interactions still need a separate run. The existing installation was left in place.

### Windows x64 upgrade

On 2026-12-28, Windows listed Spacron 6.0.12 as installed and the app was running. Both the updater’s cached installer and `Spacron-Setup-6.0.12-x64.exe` matched the [official v6.0.12 release](https://github.com/Samuel00098/spacron-releases/releases/tag/v6.0.12) SHA-256. The installed `Spacron.exe`, `resources/app.asar` and `resources/bin/spacron-daemon.exe` each matched the corresponding file extracted from the installer. This check left the running installation in place. A clean installation and the project, terminal, preview and restart steps remain unverified for this version.

## 4. Share results or file a bug

- For a passing run, post your summary in [the installer testing thread](https://github.com/Samuel00098/spacron/issues/13).
- For any reproducible bug, check [existing issues](https://github.com/Samuel00098/spacron/issues) and open a separate issue with exact environment details and the first failing step.

```text
Release tag and installer filename:
Operating system, version, and CPU architecture:
Package format (Setup.exe / DMG / AppImage / DEB / RPM):
Fresh install or upgrade:
Steps passed:
First failure, expected result, and actual result (and whether it repeats on relaunch):
```

Remove usernames, private file paths, and credentials from screenshots or logs. Use the [security reporting guide](../SECURITY.md) for sensitive findings.
