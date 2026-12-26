# Where each ACP agent says a background command ended

Checked on real sessions, 2026-12. ACP itself has no message for this.

- Grok: `_x.ai/session/update` with `task_backgrounded`, `background_tasks` (the full list) and `task_completed`.
- OpenCode: the start is in the call's result text (shell ID, PID, output file). ACP never sends the end, so
  the PID is watched.
- Copilot: the start is in the call's result (`shellId`). The end is only in
  `~/.copilot/session-state/<id>/events.jsonl` (`system.notification`, `shell_completed`). No output file.
  "Detached" shells were never seen to report an end, so they are not listed.
- Antigravity: both are in `antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`. Its reminders
  ("Timer: …") look the same but often log no end.
- Cursor (read from its program 2026.12.23, not seen live): `~/.cursor/projects/<project>/terminals/<n>.txt` opens
  with a block holding pid, command, status and start time, rewritten every 5 s. It names no chat, so commands
  are matched to the ones the chat ran. ACP says nothing about it. On Windows the CLI is
  `%LOCALAPPDATA%\cursor-agent\cursor-agent.cmd`, which `command -v` in Git Bash does not find.
- Pi has no background commands. Kimi, Hermes and OMP were not installed, so nothing is known.
- The first four replay old starts while a chat loads.
