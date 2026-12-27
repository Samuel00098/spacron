# How a bot run gets its connectors

Claude: `--mcp-config` (`bots.rs`). Codex: `-c mcp_servers.*` overrides
(`codex_mcp_flags`). Everyone else: `remote/bot_mcp.rs` writes the agent's
project config file into the bot's home for the run and restores it after.

- Adding an agent = one row in `DIALECTS`; an agent with no row gets `.mcp.json`
  (best effort, unverified per agent). The entry shapes mirror the `inject*Config`
  functions in `mcpBridge.ts` -- change one, check the other.
- Spacron's own SSE address is rewritten to its `/mcp` twin for non-Claude agents.
- Checked against the real CLIs (2026-11-23): grok loads `.grok/config.toml`
  (`grok mcp list`), kilo resolves `opencode.json` (`kilo debug config`), dsh
  composes our `--patch` (`--dump-config`), pi ignores `.pi/mcp.json` until
  trusted and `--approve` is its trust override. Not run end to end: any model
  call actually using a connector. opencode's `mcp list` shows nothing outside a
  git repo, but `opencode debug config` does resolve the file.
- droid reads only a global file (the desktop syncs it), so a bot's picks do not
  apply to it; `GLOBAL_ONLY` in `bot_mcp.rs`. Its Spacron calls are untagged, so
  they would use the user's own browser tabs (droid is not a bot agent today).
- agy reads `.agents/mcp_config.json` in its working folder AND the global file.
  On a shared name the global entry wins, so the bot's tagged Spacron server is
  written as `spacron-bot` and `mcp(spacron-mcp/*)` is denied. Without that, a
  bot's `browser_*` calls carry no bot id and drive the user's browser tabs.
  Checked on agy 1.6.4 (2026-12-27): no git repo or `--add-dir` needed, and
  `--settings` deny rules hold under `--dangerously-skip-permissions`. Not
  checked with a managed account (`--gemini_dir`). Other global connectors still
  load whatever the bot picks (`GLOBAL_MCP_ONLY` in `BotsPanel.tsx`). Gemini/Cursor loading their file headless is unverified.
- Headless agy auto-denies anything not pre-approved (`agy_permission_flags` in
  `bots.rs`). Checked on agy 1.5.18 (2026-11-26): `--settings` with
  `mcp(server/*)` lets the call through. `read_url(*)` and
  `accept-edits` were not run live. Automations do not get these flags.
- Access levels per agent live in `bot_command` (`bots.rs`). Seen live
  (2026-11-26): opencode 2.4.1 and kilo 7.8.32 honour the env-defined agent
  (v1 `agent.permission` shape works on both); grok 1.0.92 `dontAsk` refuses
  writes. dsh and pi flags are from their help only (no key / no credit).
- Grok ignores a bot home's `.grok/config.toml` servers headless while the
  folder is untrusted. `--trust` would also run hooks found there, which a
  bot with folder access could write; not added.
- Gemini gets no connector pre-approval yet (not installed to verify).
- Codex 0.180.0 on Windows (2026-12-27, live): `codex exec` defaults to
  approval `on-request` and then refuses its own requests, and with no
  `windows.sandbox` set `workspace-write` becomes read-only, so a limited bot
  could not even read its prompt file ("approval request failed"). It needs
  both `approval_policy="never"` and `windows.sandbox="unelevated"`; `never`
  alone is "blocked by policy". Containment was checked outside Temp, which
  Codex always lets a bot write to.
- Codex starts its turn without servers that are still starting ("startup
  still pending"); only `required=true` makes it wait, and a dead required
  server fails the run. Automations (`agent_command`) get none of these flags.
- Every CLI has its own tool-call limit. `run_mcp_config` writes the run's limit
  ("Stop a bot run after") as `timeout` (ms) on Spacron's entry only, and each
  dialect translates it (`Dialect::limit`). Defaults and keys, 2026-12-28:
  Codex 60 s `tool_timeout_sec`; OpenCode 5 s `timeout` ms; agy 3 min
  `timeoutSeconds` (`timeout`, `timeout_seconds`, `toolTimeout` are silently
  ignored); Claude `timeout` ms: all probed live. From docs or source only: Pi
  60 s `timeout` in SECONDS, Grok 6000 s `tool_timeout_sec`, dsh 60 s
  `toolCallTimeoutMs`, and gemini/qwen/kiro `timeout` ms. Cursor, amp and devin
  have no known key.
- Node's `fetch` also drops a request with no response headers after 5 minutes,
  whatever the tool limit (dsh does this, measured at 306 s). That is why `/mcp`
  turns a reply slower than 30 s into an event stream (`answer_or_stream`).
