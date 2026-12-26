import { app, dialog, ipcMain, session, BrowserWindow } from 'electron';
import { downloadExtension } from 'electron-chrome-web-store';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

type Entry = { id: string; name: string; version: string; directory: string; enabled: boolean; managed?: string };
type Request = { action: 'list' | 'store' | 'folder' | 'toggle' | 'remove' | 'import' | 'chrome' | 'open'; value?: string };
const registry = new Map<string, Entry[]>();
const failures = new Set<Entry>();
const dataRoot = () => path.join(app.getPath('userData'), 'browser-addons');
const valid = (p: string) => p === 'persist:spacron-browser' || /^persist:spacron-profile-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p);

export function storeId(input: string) {
  const value = input.trim();
  if (/^[a-p]{32}$/.test(value)) return value;
  const match = /^https:\/\/(?:chromewebstore\.google\.com\/detail|chrome\.google\.com\/webstore\/detail)\/(?:[^/?#]+\/)?([a-p]{32})(?:[/?#].*)?$/.exec(value);
  if (!match) throw new Error('Paste a Chrome Web Store listing URL or extension ID.');
  return match[1];
}

async function save() {
  const file = path.join(dataRoot(), 'profiles.json');
  await fs.mkdir(dataRoot(), { recursive: true });
  await fs.writeFile(file + '.tmp', JSON.stringify(Object.fromEntries(registry)));
  await fs.rename(file + '.tmp', file);
}

async function removeFiles(entry: Pick<Entry, 'managed'>) {
  // Only remove a generated installation directory, never a user-selected folder.
  if (entry.managed && /^[a-f0-9-]{36}$/.test(entry.managed)) {
    await fs.rm(path.join(dataRoot(), entry.managed), { recursive: true, force: true });
  }
}

async function approve(win: BrowserWindow, message: string, detail: string, action: string) {
  const result = await dialog.showMessageBox(win, {
    type: 'warning', message, detail, buttons: ['Cancel', action], cancelId: 0, defaultId: 0,
  });
  return result.response === 1;
}

// Read only extension names and IDs from a user-chosen Chrome Extensions directory.
// Fetch a fresh package from the store instead of loading another browser's files.
async function chromeCatalog(win: BrowserWindow) {
  const home = app.getPath('home');
  const root = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Google', 'Chrome', 'User Data')
    : process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Google/Chrome')
    : path.join(home, '.config/google-chrome');
  const result = await dialog.showOpenDialog(win, {
    title: 'Choose the Extensions folder of a Chrome profile', properties: ['openDirectory'],
    defaultPath: path.join(root, 'Default', 'Extensions'),
  });
  if (result.canceled) return [];
  const folder = result.filePaths[0];
  const choices: Array<{ id: string; name: string }> = [];
  for (const dir of await fs.readdir(folder, { withFileTypes: true })) {
    if (!dir.isDirectory() || !/^[a-p]{32}$/.test(dir.name)) continue;
    const base = path.join(folder, dir.name);
    try {
      const versions = (await fs.readdir(base, { withFileTypes: true }))
        .filter(v => v.isDirectory() && /^\d[\d._]*$/.test(v.name))
        .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }));
      if (!versions.length) continue;
      const version = path.join(base, versions[0].name);
      const manifest = JSON.parse(await fs.readFile(path.join(version, 'manifest.json'), 'utf8'));
      let name = String(manifest.name || dir.name);
      const key = /^__MSG_(.+)__$/.exec(name)?.[1];
      if (key) {
        name = dir.name;
        for (const locale of ['en', 'en_US', manifest.default_locale]) {
          if (!locale || !/^[a-zA-Z_]+$/.test(locale)) continue;
          try {
            const messages = JSON.parse(await fs.readFile(path.join(version, '_locales', locale, 'messages.json'), 'utf8'));
            if (messages[key]?.message) { name = String(messages[key].message); break; }
          } catch { /* Try the next locale. */ }
        }
      }
      choices.push({ id: dir.name, name });
    } catch { /* Chrome may be updating this entry. */ }
  }
  if (!choices.length) throw new Error('No extensions found. Choose the Extensions folder inside your Chrome profile.');
  return choices.sort((a, b) => a.name.localeCompare(b.name));
}

async function install(win: BrowserWindow, s: Electron.Session, entries: Entry[], request: Request) {
  let managed: string | undefined;
  let directory: string;
  let expected: string | undefined;
  if (request.action === 'store') {
    expected = storeId(request.value ?? '');
    if (entries.some(e => e.id === expected)) throw new Error('Already installed in this profile.');
    managed = randomUUID();
    try {
      directory = await downloadExtension(expected, path.join(dataRoot(), managed));
    } catch {
      await removeFiles({ managed });
      throw new Error('Chrome Web Store download failed. Check the listing or choose an unpacked extension folder.');
    }
  } else {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose the extension version folder containing manifest.json', properties: ['openDirectory'],
    });
    if (result.canceled) return;
    directory = result.filePaths[0];
  }
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
    if (!manifest.name || !manifest.version) throw new Error('Invalid extension manifest.');
    if (entries.some(e => e.directory === directory)) throw new Error('Already installed in this profile.');
    const permissions = [...(manifest.permissions ?? []), ...(manifest.host_permissions ?? []),
      ...(manifest.content_scripts ?? []).flatMap((script: { matches?: string[] }) => script.matches ?? [])];
    const detail = [
      expected ?? directory,
      'This extension can access data in the selected browser profile. Install only if you trust its publisher.',
      'Requested permissions and sites: ' + ([...new Set(permissions)].join(', ') || 'None listed'),
      'Electron supports only some Chrome features.',
    ].join('\n\n');
    if (!await approve(win, 'Install ' + manifest.name + ' ' + manifest.version + '?', detail, 'Install')) return;
    const extension = await s.extensions.loadExtension(directory);
    if (expected && extension.id !== expected) {
      s.extensions.removeExtension(extension.id);
      throw new Error('Unexpected extension identity.');
    }
    if (entries.some(e => e.id === extension.id)) throw new Error('Already installed in this profile.');
    entries.push({ id: extension.id, name: extension.name, version: extension.version, directory, managed, enabled: true });
    managed = undefined;
  } finally {
    await removeFiles({ managed });
  }
}

// Only accept an export picked by the user. Cookie values never enter renderer IPC.
export function importCookie(row: Record<string, unknown>): Electron.CookiesSetDetails | null {
  if (!row || typeof row.domain !== 'string' || typeof row.name !== 'string' || typeof row.value !== 'string') return null;
  const host = row.domain.replace(/^\./, '');
  if (!/^[a-z0-9.-]+$/i.test(host) || !host || row.partitionKey) return null;
  const expirationDate = typeof row.expirationDate === 'number' ? row.expirationDate : undefined;
  if (expirationDate !== undefined && expirationDate <= Date.now() / 1000) return null;
  const secure = row.secure === true;
  const sameSite = row.sameSite === 'strict' || row.sameSite === 'lax' || row.sameSite === 'no_restriction'
    ? row.sameSite : 'unspecified';
  return {
    url: (secure ? 'https://' : 'http://') + host + '/',
    domain: row.hostOnly === true || !row.domain.startsWith('.') ? undefined : row.domain,
    name: row.name, value: row.value, path: typeof row.path === 'string' ? row.path : '/',
    httpOnly: row.httpOnly === true, secure, expirationDate, sameSite,
  };
}

async function importSession(win: BrowserWindow, s: Electron.Session) {
  const result = await dialog.showOpenDialog(win, {
    title: 'Import your cookie export', properties: ['openFile'], filters: [{ name: 'Cookies JSON', extensions: ['json'] }],
  });
  if (result.canceled) return '';
  const file = result.filePaths[0];
  if ((await fs.stat(file)).size > 8_000_000) throw new Error('Choose an export smaller than 8 MB.');
  let rows;
  try { rows = JSON.parse(await fs.readFile(file, 'utf8')); } catch { throw new Error('Invalid cookie export.'); }
  if (!Array.isArray(rows) || rows.length > 10000) throw new Error('Choose a JSON array of up to 10,000 cookies.');
  const cookies = rows.map(importCookie).filter(c => c !== null);
  if (!cookies.length) throw new Error('No supported unexpired cookies found.');
  const sites = [...new Set(cookies.map(c => new URL(c.url).hostname))];
  if (!await approve(win, 'Import ' + cookies.length + ' cookies into this profile?',
    'Existing sign-ins may be replaced. Only import your own trusted export.\n\n' + sites.slice(0, 15).join(', ') +
    (sites.length > 15 ? ' and ' + (sites.length - 15) + ' more sites' : ''), 'Import')) return '';
  let count = 0;
  for (const cookie of cookies) {
    try { await s.cookies.set(cookie); count++; } catch { /* Unsupported site or cookie. */ }
  }
  await s.cookies.flushStore();
  return count + ' imported, ' + (rows.length - count) + ' skipped. Reload your pages.';
}

function extensionPage(extension: Electron.Extension | null) {
  const manifest = extension?.manifest;
  const page = manifest?.action?.default_popup ?? manifest?.browser_action?.default_popup ??
    manifest?.options_ui?.page ?? manifest?.options_page;
  if (!extension || typeof page !== 'string' || !page) return;
  try {
    const url = new URL(page, extension.url);
    if (url.protocol === 'chrome-extension:' && url.host === extension.id) return url.href;
  } catch { /* Ignore malformed manifest paths. */ }
}

export async function registerProfileTools(window: () => BrowserWindow | null) {
  const file = path.join(dataRoot(), 'profiles.json');
  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, Entry[]>;
    for (const [partition, entries] of Object.entries(saved)) {
      if (!valid(partition) || !Array.isArray(entries)) continue;
      registry.set(partition, entries);
      for (const entry of entries) {
        if (!entry.enabled) continue;
        try { await session.fromPartition(partition).extensions.loadExtension(entry.directory); }
        catch { failures.add(entry); }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Could not restore browser extensions');
  }
  let busy = false;
  ipcMain.handle('spacron:browser:profileTools', async (event, partition: string, request: Request) => {
    const win = window();
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
        typeof partition !== 'string' || !valid(partition)) throw new Error('Invalid profile request.');
    if (busy) throw new Error('Finish the current browser operation first.');
    busy = true;
    try {
      const s = session.fromPartition(partition);
      const entries = registry.get(partition) ?? [];
      registry.set(partition, entries);
      let message = '';
      let chrome;
      switch (request.action) {
        case 'list': break;
        case 'chrome': chrome = await chromeCatalog(win); break;
        case 'open': {
          const entry = entries.find(item => item.enabled && item.id === request.value);
          const url = entry && extensionPage(s.extensions.getExtension(entry.id));
          if (!url) throw new Error('No extension page available.');
          const popup = new BrowserWindow({
            parent: win, width: 460, height: 580, show: false, autoHideMenuBar: true,
            webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false },
          });
          popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
          popup.webContents.on('will-navigate', (e, target) => {
            if (!target.startsWith('chrome-extension://' + entry.id + '/')) e.preventDefault();
          });
          try { await popup.loadURL(url); popup.show(); }
          catch { popup.destroy(); throw new Error('Could not open extension page.'); }
          break;
        }
        case 'import': message = await importSession(win, s); break;
        case 'folder':
        case 'store':
          await install(win, s, entries, request);
          await save();
          break;
        case 'toggle':
        case 'remove': {
          const entry = entries.find(item => item.id === request.value);
          if (!entry) throw new Error('Extension unavailable.');
          if (s.extensions.getExtension(entry.id)) s.extensions.removeExtension(entry.id);
          if (request.action === 'remove') entries.splice(entries.indexOf(entry), 1);
          else if (!entry.enabled || failures.has(entry)) {
            await s.extensions.loadExtension(entry.directory);
            entry.enabled = true;
          } else entry.enabled = false;
          failures.delete(entry);
          await save();
          if (request.action === 'remove') await removeFiles(entry);
          break;
        }
        default: throw new Error('Unknown profile operation.');
      }
      return { message, chrome, items: entries.map(entry => ({
        id: entry.id, name: entry.name, version: entry.version, enabled: entry.enabled,
        failed: failures.has(entry), canOpen: Boolean(extensionPage(s.extensions.getExtension(entry.id))),
      })) };
    } finally { busy = false; }
  });
}
