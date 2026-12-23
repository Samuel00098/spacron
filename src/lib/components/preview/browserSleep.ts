/**
 * Every open page is a whole Chromium process, so a project keeps only a few
 * loaded. The rest are asleep: still listed, and loaded again when shown.
 */

/** Pages out of sight that stay loaded, so going back to one is instant. */
export const LOADED_PAGES_OUT_OF_SIGHT = 3;
/** How long a page an agent just asked for waits for that agent to take control. */
export const AGENT_REQUEST_MS = 30_000;

export interface PageUse {
  id: string;
  /** When it was last shown or asked for. 0: not in this run, so it has never been loaded. */
  usedAt: number;
  /** On screen, worked in by an agent, or playing sound. */
  busy: boolean;
}

/** The pages that should be loaded now. */
export function pagesToLoad(pages: readonly PageUse[], now: number, limit = LOADED_PAGES_OUT_OF_SIGHT): Set<string> {
  const wanted = (page: PageUse) => page.busy || (page.usedAt > 0 && now - page.usedAt < AGENT_REQUEST_MS);
  const recent = pages
    .filter((page) => !page.busy && page.usedAt > 0)
    .sort((a, b) => b.usedAt - a.usedAt)
    .slice(0, limit);
  return new Set([...pages.filter(wanted), ...recent].map((page) => page.id));
}

/** The address that makes the main process put a page back as it was, history and all. */
export function wakeAddress(tabId: string, url: string): string {
  return `about:blank#spacron-wake=${encodeURIComponent(JSON.stringify([tabId, url]))}`;
}
