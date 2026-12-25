/** What the computer agent may do unasked, apart from the agent itself so a call can read it without loading the chats. */
export const computerAgentStorageKey = 'spacron_computer_agent';

export function getComputerAgentAccess(): { access: 'full-access' | 'ask'; skipConfirm: boolean } {
  try {
    const saved = JSON.parse(localStorage.getItem(computerAgentStorageKey) ?? 'null');
    if (saved?.access === 'ask') return { access: 'ask', skipConfirm: false };
    return { access: 'full-access', skipConfirm: saved?.skipConfirm === true };
  } catch {
    return { access: 'full-access', skipConfirm: false };
  }
}
