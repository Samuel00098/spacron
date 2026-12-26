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
- Pi has no background commands. Cursor, Kimi, Hermes and OMP were not installed, so nothing is known.
- All four replay old starts while a chat loads.
