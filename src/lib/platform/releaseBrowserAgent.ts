import { getElectronBridge } from './bridge';

/**
 * An agent's turn is over: take its activity strip off the in-app browser.
 * `agentId` is the id the browser tools ran under (see src-tauri/src/mcp/mod.rs).
 */
export function releaseBrowserAgent(agentId: string): void {
  try {
    void getElectronBridge()?.browser?.releaseAgentControl?.(agentId)?.catch(() => undefined);
  } catch {
    // No desktop bridge: there is no in-app browser to release.
  }
}
