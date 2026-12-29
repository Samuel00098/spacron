import { signInCodex } from './codex-signin';
import type { DetectedAgent } from '$lib/stores/usage';
import { showToast } from '$lib/stores/notification';

export function shouldOfferSignIn(det: DetectedAgent | undefined): boolean {
  return Boolean(det?.installed && det.detectsSignIn && !det.signedIn);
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
