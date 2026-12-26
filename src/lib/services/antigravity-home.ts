/**
 * Antigravity (`agy`) picks its data folder from a flag only: no environment
 * variable moves it (checked on 1.6.4, where `GEMINI_HOME` is ignored). Every
 * launch under a managed account therefore needs `--gemini_dir` as well as the
 * account environment, or it silently runs as the user's main login.
 */
function executableName(command: string): string {
  const first = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command);
  const path = /^[^"']*[\\/]agy(?:\.exe)?$/i.test(command) ? command : first?.[1] ?? first?.[2] ?? first?.[3] ?? '';
  return (path.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
}

/** The managed account folder in a launch environment, or null for the main login. */
export function antigravityHome(env: Record<string, string> | null | undefined): string | null {
  // Both, so a `GEMINI_HOME` the user set for something else is left alone.
  return env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE && env.GEMINI_HOME ? env.GEMINI_HOME : null;
}

/** Arguments for a direct launch. They go before a subcommand such as `acp`. */
export function antigravityHomeArgs(command: string, env: Record<string, string> | null | undefined): string[] {
  const home = antigravityHome(env);
  return home && ['agy', 'antigravity'].includes(executableName(command)) ? [`--gemini_dir=${home}`] : [];
}

/** The same flag for a line typed into a shell, with its leading space. */
export function antigravityHomeFlag(home: string | null | undefined): string {
  return home ? ` "--gemini_dir=${home}"` : '';
}
