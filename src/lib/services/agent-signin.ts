import { signInCodex } from './codex-signin';
import type { DetectedAgent } from '$lib/stores/usage';
import { showToast } from '$lib/stores/notification';

export function shouldOfferSignIn(det: DetectedAgent | undefined): boolean {
  return Boolean(det?.installed && det.detectsSignIn && !det.signedIn);
}

// Keep in sync with login_args in terminal.rs and the dedicated Codex browser flow.
export function supportsChatSignIn(command: string, remote: boolean, accountId: string, activeCodexId: string) {
  if (remote) return false;
  if (command === 'codex') return accountId === activeCodexId;
  return ['claude', 'opencode', 'cody', 'grok', 'copilot', 'cursor-agent', 'agy', 'amp', 'kimi', 'gemini', 'droid'].includes(command);
}

export async function runAgentSignIn(opts: { command: string; name: string; accountId?: string }) {
  if (opts.command === 'codex') return signInCodex();
  try {
    const { startProviderLogin } = await import('./provider-login');
    await startProviderLogin(opts);
  } catch (error) {
    showToast(`Could not start ${opts.name} sign-in. ${String(error)}`, 'error');
  }
}
