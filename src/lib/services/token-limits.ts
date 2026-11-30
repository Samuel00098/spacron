import { agentExecutable } from '$lib/services/orchestrator/agent-rules-file';
import { get } from '$lib/stores/storeCompat';
import { tokenSaver } from '$lib/stores/tokenSaver';

/**
 * The CLIs' own limits that Token saver turns on. Only documented settings go
 * here: Claude Code's environment variables (code.claude.com/docs/en/env-vars)
 * and Codex's config keys (config reference), so far. Other CLIs get the frugal
 * habits in their brief and nothing else.
 *
 * They trim what is carried from turn to turn, not what the model can do:
 * shorter command and MCP output (the full output stays reachable by running a
 * narrower command), and earlier compaction of a long conversation.
 */
const CLAUDE_ENV: Record<string, string> = {
  BASH_MAX_OUTPUT_LENGTH: '12000', // characters; default 30000
  MAX_MCP_OUTPUT_TOKENS: '10000', // default 25000
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000', // 1M-window models otherwise grow far past this
  CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
};

const CODEX_CONFIG = ['tool_output_token_limit=6000', 'model_auto_compact_token_limit=200000'];

export function tokenSaverEnv(command: string | null | undefined): Record<string, string> {
  return command && get(tokenSaver) && agentExecutable(command) === 'claude' ? { ...CLAUDE_ENV } : {};
}

/** Codex `-c` pairs as separate arguments, for a process started without a shell. */
export function tokenSaverArgs(command: string | null | undefined): string[] {
  return command && get(tokenSaver) && agentExecutable(command) === 'codex'
    ? CODEX_CONFIG.flatMap((entry) => ['-c', entry])
    : [];
}

/** The same as a launch-line suffix with a leading space, or ''. */
export function tokenSaverFlags(command: string | null | undefined): string {
  const args = tokenSaverArgs(command);
  return args.length ? ` ${args.join(' ')}` : '';
}
