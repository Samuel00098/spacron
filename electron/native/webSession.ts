import { BrowserWindow, session } from 'electron';

export interface WebSessionConnectParams {
  provider: string;
  name: string;
  loginUrl: string;
  origin: string;
  theme?: string | null;
  authCookies?: string[];
  extraCookies?: string[];
}

const openLoginWindows = new Map<string, BrowserWindow>();
const POLL_INTERVAL_MS = 700;
const CONNECT_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Opens a real Chromium BrowserWindow for vendor sign-in (OpenCode, MiniMax,
 * Cursor, etc.) in an isolated session partition, polls for an allowlisted
 * auth cookie, closes the window immediately on capture, and returns the
 * cookies directly to the Rust daemon over loopback WS so cookie values NEVER
 * enter the React renderer process.
 */
export async function connectWebSession(
  params: WebSessionConnectParams,
  icon?: Electron.NativeImage,
): Promise<{ cookies: Array<{ name: string; value: string }> }> {
  const { provider, name, loginUrl, origin, theme, authCookies = [] } = params;

  const existing = openLoginWindows.get(provider);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return { cookies: [] };
  }

  const partition = `persist:spacron-web-session-${provider}`;
  const sess = session.fromPartition(partition);

  const bg = theme === 'light' ? '#f8fafc' : '#101010';
  const win = new BrowserWindow({
    width: 520,
    height: 720,
    title: `Sign in to ${name}`,
    icon,
    backgroundColor: bg,
    resizable: true,
    autoHideMenuBar: true,
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  openLoginWindows.set(provider, win);
  win.on('closed', () => {
    openLoginWindows.delete(provider);
  });

  await win.loadURL(loginUrl);

  const authSet = new Set(authCookies);
  const deadline = Date.now() + CONNECT_TIMEOUT_MS;

  const captured = await new Promise<Array<{ name: string; value: string }>>((resolve) => {
    let settled = false;
    const finish = (cookies: Array<{ name: string; value: string }>) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      resolve(cookies);
    };

    win.once('closed', () => finish([]));

    const timer = setInterval(async () => {
      if (win.isDestroyed() || Date.now() > deadline) {
        finish([]);
        return;
      }
      try {
        const list = await sess.cookies.get({ url: origin });
        const hasAuth =
          authSet.size > 0
            ? list.some((c) => authSet.has(c.name) && c.value.length > 0)
            : list.length > 0;
        if (hasAuth) {
          finish(list.map((c) => ({ name: c.name, value: c.value })));
        }
      } catch {
        // ignore transient cookie-read errors while navigating
      }
    }, POLL_INTERVAL_MS);
  });

  if (!win.isDestroyed()) {
    win.close();
  }

  return { cookies: captured };
}
