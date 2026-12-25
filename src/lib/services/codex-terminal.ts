import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { get, writable } from '$lib/stores/storeCompat';
import { agentRemoteControl } from '$lib/stores/settings';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { remoteControlWanted } from '$lib/services/structured-chat/claude-remote';

/**
 * Codex's remote control status per terminal, for terminals running on the
 * hidden server Spacron starts (Windows; see `commands/codex_terminal.rs`).
 * A terminal without an entry has no such server.
 */
export const codexTerminalRemote = writable<Record<number, string>>({});

const note = (id: number, status: string) => codexTerminalRemote.update((all) => ({ ...all, [id]: status }));
const forget = (id: number) => codexTerminalRemote.update((all) => {
  if (!(id in all)) return all;
  const { [id]: _gone, ...rest } = all;
  return rest;
});

let watching = false;
function watch(): void {
  if (watching) return;
  watching = true;
  void listen<{ id: number; status: string }>('codex-terminal-remote', ({ payload }) => {
    if (payload.id in get(codexTerminalRemote)) note(payload.id, payload.status);
  });
  let last = remoteControlWanted('codex');
  agentRemoteControl.subscribe((settings) => {
    const wanted = remoteControlWanted('codex', settings);
    if (wanted === last) return;
    last = wanted;
    for (const id of Object.keys(get(codexTerminalRemote))) void setCodexTerminalRemote(Number(id), wanted);
  });
}

/** Codex is no longer running in this terminal: end the server it was using. */
export function stopCodexTerminal(id: number): void {
  if (!(id in get(codexTerminalRemote))) return;
  forget(id);
  void invoke('codex_terminal_stop', { id }).catch(() => {});
}

/** Codex lets one of its processes per computer hold the connection; others get `errored`. */
export async function setCodexTerminalRemote(id: number, enabled: boolean): Promise<string> {
  try {
    const status = await invoke<string>('codex_terminal_remote', { id, enabled });
    note(id, status);
    return status;
  } catch (error) {
    console.warn('[codex] Terminal remote control:', error);
    note(id, 'errored');
    return 'errored';
  }
}

export const codexTerminalPairingCode = (id: number) => invoke<string>('codex_terminal_pairing_code', { id });

const YOLO = /\s--(?:dangerously-bypass-approvals-and-sandbox|yolo)(?=\s|$)/;
const POLICY = /\s(?:--ask-for-approval|-a)[\s=]+([a-z-]+)(?=\s|$)/;
const SANDBOX = /\s(?:--sandbox|-s)[\s=]+([a-z-]+)(?=\s|$)/;

/**
 * A line resuming a chat, without its permission flags: Codex refuses those for
 * a chat on a server, so the server loads the chat with them instead. Null when
 * the flags are there but the chat is not named (`resume --last`).
 */
function splitResume(line: string) {
  if (!/\s(?:resume|fork)(?=\s|$)/.test(line)) return { line, resume: null };
  const yolo = YOLO.test(line);
  const approvalPolicy = yolo ? 'never' : POLICY.exec(line)?.[1];
  const sandbox = yolo ? 'danger-full-access' : SANDBOX.exec(line)?.[1];
  if (!approvalPolicy && !sandbox) return { line, resume: null };
  const threadId = /\sresume\s+([0-9a-f]{8}-[0-9a-f-]{27})(?=\s|$)/i.exec(line)?.[1];
  if (!threadId) return null;
  return {
    line: line.replace(YOLO, '').replace(POLICY, '').replace(SANDBOX, ''),
    resume: { threadId, approvalPolicy, sandbox },
  };
}

/**
 * The launch line for a terminal about to start `preset`. A plain Codex launch
 * on Windows (one `platformLaunchFlags` gave `--no-daemon`) gets a hidden
 * server of its own, so its remote control works; whenever that is not
 * possible, the line is returned as it was.
 */
export async function withCodexServer(
  id: number,
  preset: string,
  launchCommand: string,
  line: string,
  notifyFlags = '',
): Promise<string> {
  const split = !get(remoteTarget)
    && remoteControlWanted('codex')
    && preset === 'codex'
    && /^codex(\.cmd|\.exe)?$/i.test(launchCommand.trim())
    && line.split(' --no-daemon').length === 2
    && !/\s--remote(?=[\s=]|$)/.test(line)
    ? splitResume(line)
    : null;
  if (!split) {
    stopCodexTerminal(id);
    return line;
  }
  try {
    watch();
    const address = await invoke<string>('codex_terminal_start', { id, notifyFlags, resume: split.resume });
    if (!address) return line;
    note(id, 'connecting');
    void setCodexTerminalRemote(id, true);
    return split.line.replace(' --no-daemon', () => ` --remote "${address}"`);
  } catch (error) {
    console.warn('[codex] No server for this terminal, launching without remote control:', error);
    stopCodexTerminal(id);
    return line;
  }
}
