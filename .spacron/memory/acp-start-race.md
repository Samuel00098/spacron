# ACP "session not found" was a start race, not a missing session

Symptom: an OpenCode (or other ACP) chat fails every turn with
`Invalid params: session not found: ses_…`, while that id IS in OpenCode's
database. The agent keeps sessions in memory per process, so the id was valid —
just for a different process.

Cause (fixed 2026-12-09): `start()` checked `sessions.has` before several awaits
and registered after them, so two starts on one pane spawned two agents and the
later `session/new` reply wrote its id onto the other process. Starts now join
the one in flight, and a reply is applied only to the process that sent it.

To diagnose a future one: OpenCode keeps sessions in
`~/.local/share/opencode/opencode.db`, table `session_v2` (`id`, `directory`,
`time_created`). Two empty sessions for one chat folder created milliseconds
apart is the signature of a double start. Open the db read-only.

Claude and Pi had the same check-then-await shape (double spawn, though no
crossed ids since their CLIs report their own id). They now go through the
shared `createStartGate` in `structured-chat/start-gate.ts`; a new adapter whose
`start` awaits before registering the pane should use it too.
