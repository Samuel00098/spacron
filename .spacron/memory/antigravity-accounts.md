# Antigravity accounts need a flag, not an environment variable

Checked on `agy` 1.6.4 (2026-12):

- `GEMINI_HOME` and every other home variable tried are ignored. Only `--gemini_dir=<folder>`, placed before
  any subcommand (`agy --gemini_dir=X acp`), moves its data.
- The flag alone still signs in as the main account, from the OS credential store. It also needs
  `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`; the login is then `<folder>/antigravity-cli/antigravity-oauth-token`.
- The folder also holds MCP servers and hooks (`config/mcp_config.json`, `config/hooks.json`), so a managed
  account has none unless they are copied from `~/.gemini/config`.
- A chat is `antigravity-cli/conversations/<id>.db` plus `antigravity-cli/brain/<id>/`. With both copied, the CLI
  lists the chat in the other folder. Resuming one under a second login has not been tried.
