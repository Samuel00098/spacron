/** What the computer agent is called in the pill, in Settings and by voice. The user can change it. */
import { get, writable } from '$lib/stores/storeCompat';

export const DEFAULT_COMPUTER_AGENT_NAME = 'Dash';
export const MAX_COMPUTER_AGENT_NAME = 24;

const storageKey = 'spacron_computer_agent_name';

/** It goes into the agents' instructions too, so one short line. */
function clean(name: string): string {
  return name.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, MAX_COMPUTER_AGENT_NAME).trim();
}

function saved(): string {
  try { return clean(localStorage.getItem(storageKey) ?? ''); } catch { return ''; }
}

export const computerAgentName = writable(saved() || DEFAULT_COMPUTER_AGENT_NAME);

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === storageKey) computerAgentName.set(saved() || DEFAULT_COMPUTER_AGENT_NAME);
  });
}

export const getComputerAgentName = (): string => get(computerAgentName);

/** An empty name goes back to the usual one. */
export function saveComputerAgentName(name: string): void {
  const next = clean(name);
  try {
    if (next) localStorage.setItem(storageKey, next);
    else localStorage.removeItem(storageKey);
  } catch { /* restricted storage */ }
  computerAgentName.set(next || DEFAULT_COMPUTER_AGENT_NAME);
}
