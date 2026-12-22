import { agentExecutable } from '$lib/services/orchestrator/agent-rules-file';
import { persisted } from '$lib/stores/chatViewSettings';
import { get } from '$lib/stores/storeCompat';
import { tokenSaver } from '$lib/stores/tokenSaver';

/**
 * The CLIs' own limits that Token saver and Auto-compact turn on. Only documented settings go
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

/** Sizes offered for auto-compact; 0 leaves each CLI to its own default. */
export const AUTO_COMPACT_LIMITS = [0, 100_000, 150_000, 200_000, 300_000] as const;
/** Claude Code accepts no window under 100k. */
export const AUTO_COMPACT_MIN_K = 100;
export const AUTO_COMPACT_MAX_K = 1000;

const savedSize = (raw: unknown) =>
  typeof raw === 'number' && raw >= AUTO_COMPACT_MIN_K * 1000 && raw <= AUTO_COMPACT_MAX_K * 1000 ? raw : 0;

/** Settings > Agents > Auto-compact: the size the user chose, or 0. */
export const autoCompactLimit = persisted<number>('spacron_auto_compact_limit_v1', 0, savedSize);

/** Claude Code's own size; 0 follows autoCompactLimit. */
export const claudeAutoCompactLimit = persisted<number>('spacron_claude_auto_compact_limit_v1', 0, savedSize);

/** Only these CLIs have a documented setting for it. */
export function canAutoCompact(command: string | null | undefined): boolean {
  const agent = command ? agentExecutable(command) : '';
  return agent === 'claude' || agent === 'codex';
}

/** Environment for a Claude launch: Token saver's limits, then the user's own size. */
export function tokenSaverEnv(command: string | null | undefined): Record<string, string> {
  if (!command || agentExecutable(command) !== 'claude') return {};
  const limit = get(claudeAutoCompactLimit) || get(autoCompactLimit);
  return {
    ...(get(tokenSaver) ? CLAUDE_ENV : {}),
    ...(limit ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(limit) } : {}),
  };
}

/** Codex `-c` pairs as separate arguments, for a process started without a shell. */
export function tokenSaverArgs(command: string | null | undefined): string[] {
  if (!command || agentExecutable(command) !== 'codex') return [];
  const limit = get(autoCompactLimit);
  const saver = get(tokenSaver) ? CODEX_CONFIG : [];
  const config = limit
    ? [...saver.filter((entry) => !entry.startsWith('model_auto_compact_token_limit=')), `model_auto_compact_token_limit=${limit}`]
    : saver;
  return config.flatMap((entry) => ['-c', entry]);
}

/** The same as a launch-line suffix with a leading space, or ''. */
export function tokenSaverFlags(command: string | null | undefined): string {
  const args = tokenSaverArgs(command);
  return args.length ? ` ${args.join(' ')}` : '';
}
