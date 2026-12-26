import { agentExecutable } from '$lib/services/orchestrator/agent-rules-file';

/**
 * Claude Code and Codex no longer offer their to-do tool unless asked (seen with
 * Claude Code 2.1.358 and Codex 0.180), which leaves the chat's to-do list empty.
 * Other agents offer theirs without a setting.
 */
const CODEX_CONFIG = 'tools.update_plan.enabled=true';

/** Environment that makes Claude offer its to-do tools. */
export function todoToolEnv(command: string | null | undefined): Record<string, string> {
  return command && agentExecutable(command) === 'claude' ? { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' } : {};
}

/** The `-c` pair that makes Codex offer its plan tool. A Codex that doesn't know the key ignores it. */
export function todoToolArgs(command: string | null | undefined): string[] {
  return command && agentExecutable(command) === 'codex' ? ['-c', CODEX_CONFIG] : [];
}

/** The same as a launch-line suffix with a leading space, or ''. */
export function todoToolFlags(command: string | null | undefined): string {
  const args = todoToolArgs(command);
  return args.length ? ` ${args.join(' ')}` : '';
}
