# Desktop smoke test

Use a [published installer](https://github.com/Samuel00098/spacron-releases/releases/latest) and an empty folder. This checks the desktop workspace without an agent account, a source build or a private project.

| Step | Action | Expected result |
| --- | --- | --- |
| Install | Record the release tag, installer filename, OS version and CPU architecture. Install and launch Spacron. | The main window opens. If the OS blocks installation, record the warning and stop. |
| Open | Create an empty folder called `spacron-smoke` and choose **Open Project**. | The project opens and its file explorer is available. |
| Edit | Create `hello.txt`, enter `Hello from Spacron` and save. | Close and reopen the file. The text is unchanged. |
| Terminal | Open the project terminal. Run `type hello.txt` on Windows or `cat hello.txt` on macOS or Linux. | The terminal prints the saved text. |
| Restart | Quit the app, launch it again and reopen the folder. | The same file opens with its contents intact. |

## Share a result

Check [existing issues](https://github.com/Samuel00098/spacron/issues) before opening a bug. For a successful run, add a short result to [the installer testing thread](https://github.com/Samuel00098/spacron/issues/13). For a failure, include the first failing step and whether it repeats on a second launch.

```text
Release tag and installer filename:
Operating system and CPU:
Fresh install or upgrade:
Steps passed:
First failure, expected result and actual result:
```

Remove usernames, private paths and credentials from screenshots or logs. Use the [security reporting guide](../SECURITY.md) for sensitive findings.
