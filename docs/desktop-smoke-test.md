# Desktop installer smoke test

Use a [published installer](https://github.com/Samuel00098/spacron-releases/releases/latest) and a disposable empty folder. This checklist verifies a released desktop package end-to-end without compiling from source, signing in to a paid AI provider, or opening a private repository.

## 1. Pick the official release asset

Download the installer for your OS and CPU architecture from the [latest release](https://github.com/Samuel00098/spacron-releases/releases/latest):

| Platform | Architecture | Official asset pattern |
| --- | --- | --- |
| Windows | x64 | `Spacron-Setup-<version>-x64.exe` |
| Windows | ARM64 | `Spacron-Setup-<version>-arm64.exe` |
| macOS | Apple Silicon (ARM64) | `Spacron-<version>-arm64.dmg` |
| Linux | x64 | `Spacron-<version>-linux-x86_64.AppImage`, `Spacron-<version>-linux-amd64.deb`, or `Spacron-<version>-linux-x86_64.rpm` |
| Linux | ARM64 | `Spacron-<version>-linux-arm64.AppImage`, `Spacron-<version>-linux-arm64.deb`, or `Spacron-<version>-linux-aarch64.rpm` |

## 2. Run the checklist

| Step | Action | Expected result |
| --- | --- | --- |
| Download & install | Record the release tag, exact installer filename, OS version, and CPU architecture. Install Spacron (on Windows, uninstall any older MSI build first; on Linux AppImage, mark the file executable with `chmod +x`). | Installation completes without error. If the OS gatekeeper or SmartScreen blocks installation, record the exact prompt and whether approving it succeeds. |
| Launch | Open the installed Spacron app. | The main desktop window opens cleanly with no crash or blank screen. |
| Open disposable project | Create an empty folder named `spacron-smoke` (outside any private repo) and choose **Open Project** (`Ctrl+O` / `Cmd+O`). | The folder opens and the file explorer lists the workspace. |
| Edit & save | Create `index.html` with `<h1>Hello from Spacron</h1>` and save it. Close and reopen the file. | The saved text is intact. |
| Terminal | Open the project terminal. Run `type index.html` on Windows or `cat index.html` on macOS/Linux. | The terminal opens a working shell in `spacron-smoke` and prints `<h1>Hello from Spacron</h1>`. |
| Preview a local page | In the same terminal, start a tiny static server on localhost — for example `python -m http.server 4173` (or `python3 -m http.server 4173`, or `npx --yes serve -l 4173 .`). Open **Browser** (`Ctrl+Shift+V` / `Cmd+Shift+V`) and navigate to `http://127.0.0.1:4173`. | The embedded Chromium browser renders `Hello from Spacron`. Stop the server with `Ctrl+C` when done. |
| Restart | Quit Spacron completely, launch it again, and reopen `spacron-smoke`. | The workspace opens cleanly and `index.html` still contains the saved text. |

## 3. Platform verification status

Only mark a platform **Verified** after someone actually runs the checklist above against a published installer on that OS/architecture. Do not infer that untested installers pass because one platform passed.

| Platform / package | Status | Latest verified release |
| --- | --- | --- |
| Windows x64 (`Setup.exe`) | Not yet recorded | — |
| Windows ARM64 (`Setup.exe`) | Not yet recorded | — |
| macOS Apple Silicon (`DMG`) | Not yet recorded | — |
| Linux x64 (`AppImage` / `DEB` / `RPM`) | Not yet recorded | — |
| Linux ARM64 (`AppImage` / `DEB` / `RPM`) | Not yet recorded | — |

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
