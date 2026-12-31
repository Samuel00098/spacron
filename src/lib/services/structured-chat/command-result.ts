/** How a command ended, for agents whose protocol has no field of its own for it. */
type Json = Record<string, unknown>;
const rec = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;

/**
 * The exit code in a finished ACP tool call's `rawOutput`. Each agent has its own
 * place for it (recorded 2026-12-31). Only read it from a finished call: Grok
 * reports `exit_code: 0` while the command is still running.
 */
export function acpExitCode(rawOutput: unknown): number | null {
  const raw = rec(rawOutput);
  if (!raw) return null;
  const shellExit = Array.isArray(raw.contents) ? raw.contents.map(rec).find((part) => part?.type === 'shell_exit') : null;
  // Grok; OpenCode; Copilot.
  const code = [raw.exit_code, raw.exitCode, rec(raw.metadata)?.exit, shellExit?.exitCode].find((value) => typeof value === 'number');
  if (typeof code === 'number') return code;
  // Antigravity says it in words.
  return typeof raw.output === 'string' ? spokenExitCode(raw.output, /^Command exited with code (\d+)/) : null;
}

export function spokenExitCode(text: string, pattern: RegExp): number | null {
  const code = pattern.exec(text)?.[1];
  return code ? Number(code) : null;
}

/** Times running commands, for agents that do not say how long one took. */
export function createCommandTimer(now: () => number = Date.now) {
  const started = new Map<number, Map<string, number>>();
  return {
    start(sessionId: number, id: string): void {
      const calls = started.get(sessionId) ?? new Map<string, number>();
      if (!calls.has(id)) calls.set(id, now());
      started.set(sessionId, calls);
    },
    /** The user just approved this call: the wait for them is not its running time. */
    restart(sessionId: number, id: string): void {
      if (started.get(sessionId)?.has(id)) started.get(sessionId)!.set(id, now());
    },
    /** Undefined for an instant finish, which is also what replayed history looks like. */
    finish(sessionId: number, id: string): number | undefined {
      const at = started.get(sessionId)?.get(id);
      started.get(sessionId)?.delete(id);
      const took = at == null ? 0 : now() - at;
      return took >= 1000 ? took : undefined;
    },
    forget(sessionId: number): void {
      started.delete(sessionId);
    },
  };
}
