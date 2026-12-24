/** What the server lets this phone do while no desktop is connected. */
export interface ServerControl {
  /** Messages, stop and approvals go straight to the agents. */
  on: boolean;
  /** Allowed, but refused on this connection because it is not private. */
  blocked?: boolean;
}

/** The line above the message box when a chat is reached through the server, or null when there is nothing to say. */
export function serverChatNote(control: ServerControl | undefined, needsDesktop: boolean, queuedNote?: string | null): string | null {
  if (control?.blocked) return 'Messages wait for your computer. To run agents from here, connect over Tailscale or a wss:// address.';
  if (needsDesktop) {
    return control?.on
      ? 'The agent is waiting for an answer that can only be given on your computer.'
      : 'The agent is waiting for an answer. Answer on your computer, or turn on control for this phone in Spacron’s phone settings.';
  }
  if (!control?.on) return 'Your computer is off. Messages are delivered when it is back.';
  return queuedNote || null;
}

export function serverStatusLabel(control: ServerControl | undefined): string {
  return control?.on ? 'Online via server' : 'Online via server (messages queue)';
}
