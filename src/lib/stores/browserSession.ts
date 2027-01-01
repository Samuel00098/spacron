import { isProfilePartition } from './browserProfiles';
import { get } from './storeCompat';
import {
  activePreviewTabId, isAllowedTabUrl, previewTabs, resetPreviewTabsState,
  restorePreviewTabsState, type PreviewTab,
} from './preview';

const key = 'spacron_browser_session_v1';
const imported = new Set<string>();
let initialPage: PreviewTab | undefined;

export function readBrowserSession(p: Record<string, unknown>) {
  const rawTabs = Array.isArray(p.tabs) ? p.tabs : [];
  const seen = new Set<string>();
  const tabs: PreviewTab[] = rawTabs.map((t: unknown): PreviewTab | null => {
    if (!t || typeof t !== 'object') return null;
    const tab = t as Record<string, unknown>;
    if (typeof tab.id !== 'string' || !tab.id || seen.has(tab.id)) return null;
    if (typeof tab.url !== 'string' || !isAllowedTabUrl(tab.url)) return null;
    seen.add(tab.id);
    const history = Array.isArray(tab.history)
      ? tab.history.filter((url): url is string => typeof url === 'string' && isAllowedTabUrl(url)) : [];
    return {
      projectId: typeof tab.projectId === 'string' ? tab.projectId : undefined,
      id: tab.id,
      title: typeof tab.title === 'string' ? tab.title : '',
      url: tab.url,
      ...(isProfilePartition(tab.partition) ? { partition: tab.partition } : {}),
      history: history.length ? history : [tab.url],
      historyIndex: typeof tab.historyIndex === 'number' && Number.isInteger(tab.historyIndex)
        ? Math.max(0, Math.min(tab.historyIndex, history.length - 1)) : 0,
      mediaPlaybackState: tab.mediaPlaybackState && typeof tab.mediaPlaybackState === 'object'
        ? {
            currentTime: typeof (tab.mediaPlaybackState as any).currentTime === 'number' ? (tab.mediaPlaybackState as any).currentTime : 0,
            paused: typeof (tab.mediaPlaybackState as any).paused === 'boolean' ? (tab.mediaPlaybackState as any).paused : true,
          }
        : undefined,
    };
  }).filter((t): t is PreviewTab => t !== null);

  const activeTabId = typeof p.activeTabId === 'string' ? p.activeTabId : null;
  return { tabs, activeTabId };
}

function hydrate() {
  try {
    const data = JSON.parse(localStorage.getItem(key) || 'null');
    if (!data) return;
    const { tabs, activeTabId } = readBrowserSession(data);
    if (tabs.length) {
      restorePreviewTabsState(tabs, activeTabId);
      initialPage = undefined;
    }
    if (Array.isArray(data.imported)) {
      for (const id of data.imported) if (typeof id === 'string') imported.add(id);
    }
  } catch { /* Storage may be unavailable or damaged. */ }
}

let pending: ReturnType<typeof setTimeout> | undefined;
function flush() {
  if (!pending) return;
  clearTimeout(pending);
  pending = undefined;
  try {
    localStorage.setItem(key, JSON.stringify({
      tabs: get(previewTabs), activeTabId: get(activePreviewTabId), imported: [...imported],
    }));
  } catch { /* Keep the live browser usable even when storage is full. */ }
}

function scheduleSave() {
  if (!pending) pending = setTimeout(flush, 200);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  initialPage = get(previewTabs)[0];
  hydrate();
  // Subscribing emits the current value. An idle window must not overwrite another window's session.
  let ready = false;
  previewTabs.subscribe(() => { if (ready) scheduleSave(); });
  activePreviewTabId.subscribe(() => { if (ready) scheduleSave(); });
  ready = true;
  window.addEventListener('pagehide', flush);
}

// Import old project tabs once, behind the current page. A later switch must
// never resurrect a closed tab or replace a live guest's navigation state.
export function importProjectBrowser(projectId: string, tabs?: PreviewTab[], activeId?: string | null) {
  if (imported.has(projectId)) return;
  if (!tabs?.length) {
    // The startup placeholder predates project selection and its default profile.
    if (initialPage && get(previewTabs).length === 1 && get(previewTabs)[0] === initialPage) {
      resetPreviewTabsState();
      initialPage = undefined;
    }
    return;
  }
  const current = get(previewTabs);
  const ids = new Set(current.map(tab => tab.id));
  const incoming = tabs.filter(tab => !ids.has(tab.id)).map(tab => ({
    ...tab, projectId, loadUrl: tab.url,
  }));
  if (incoming.length && current.length === 1 && current[0] === initialPage) {
    restorePreviewTabsState(incoming, activeId);
  } else {
    const pages = incoming.filter(tab => tab.url !== '/' && tab.url !== 'about:blank');
    if (pages.length) previewTabs.set([...current, ...pages]);
  }
  initialPage = undefined;
  imported.add(projectId);
  scheduleSave();
  flush();
}

export function resetBrowserSession() {
  imported.clear();
  resetPreviewTabsState();
  initialPage = get(previewTabs)[0];
}
