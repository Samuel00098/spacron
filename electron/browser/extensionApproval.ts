import { app, BrowserWindow } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';

type Manifest = {
  name: string; version: string; default_locale?: string; icons?: Record<string, string>;
  permissions?: string[]; host_permissions?: string[]; content_scripts?: { matches?: string[] }[];
};

export async function extensionName(directory: string, manifest: Manifest, fallback: string) {
  const key = /^__MSG_(.+)__$/.exec(manifest.name)?.[1]?.toLowerCase();
  if (!key) return manifest.name || fallback;
  for (const locale of new Set(['en', 'en_US', manifest.default_locale])) {
    if (!locale || !/^[a-zA-Z0-9_]+$/.test(locale)) continue;
    try {
      const file = path.join(directory, '_locales', locale, 'messages.json');
      const messages = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      const match = Object.keys(messages).find(k => k.toLowerCase() === key);
      const label = match && messages[match]?.message;
      if (typeof label === 'string' && label.trim()) return label.trim();
    } catch { /* Try the next translation. */ }
  }
  return fallback;
}

async function iconData(directory: string, icons: Manifest['icons']) {
  if (!icons) return '';
  for (const size of Object.keys(icons).sort((a, b) => Math.abs(+a - 96) - Math.abs(+b - 96))) {
    try {
      const file = await fs.realpath(path.resolve(directory, icons[size]));
      const relative = path.relative(await fs.realpath(directory), file);
      if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      const data = await fs.readFile(file);
      if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return data.toString('base64');
    } catch { /* A missing icon should not block review. */ }
  }
  return '';
}

function escape(value: string) {
  return value.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

const defaults = {
  'surface-menu': '#111113', 'text-primary': '#ffffff', 'text-secondary': '#a1a1aa',
  border: 'rgba(255,255,255,0.07)', 'bg-hover': 'rgba(255,255,255,0.05)', 'bg-active': 'rgba(255,255,255,0.09)',
  'button-bg': '#ffffff', 'button-hover-bg': '#f4f4f5', 'button-text': '#000000', warning: '#fbbf24', accent: '#ffffff',
};

export function dialogColors(input: unknown) {
  const colors = { ...defaults };
  if (!input || typeof input !== 'object') return colors;
  for (const key of Object.keys(colors) as (keyof typeof colors)[]) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === 'string' && /^(?:#[a-f0-9]{6}|rgba?\([0-9., ]+\))$/i.test(value)) colors[key] = value;
  }
  return colors;
}

async function dialogFonts() {
  const root = path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'static', 'fonts');
  return (await Promise.all([400, 600].map(async weight => {
    try {
      const data = await fs.readFile(path.join(root, 'inter-' + weight + '.woff2'), 'base64');
      return '@font-face{font-family:Inter;font-weight:' + weight + ';src:url(data:font/woff2;base64,' + data + ')}';
    } catch { return ''; }
  }))).join('');
}

export function approvalHtml(manifest: Manifest, name: string, source: string, icon: string,
  colors = defaults, fonts = '') {
  const permissions = new Set<string>();
  const sites = new Set<string>();
  for (const permission of manifest.permissions ?? []) {
    if (permission === '<all_urls>' || permission.includes('://')) sites.add(permission);
    else permissions.add(permission);
  }
  for (const site of manifest.host_permissions ?? []) sites.add(site);
  for (const script of manifest.content_scripts ?? []) for (const site of script.matches ?? []) sites.add(site);
  const broad = [...sites].some(site => ['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*'].includes(site));
  const list = (values: Set<string>) => [...values].map(value => '<span>' + escape(value) + '</span>').join('') || 'None requested';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'">
<title>Install extension</title>
<style>
${fonts}
:root{${Object.entries(colors).map(([key, value]) => '--' + key + ':' + value).join(';')}}
*{box-sizing:border-box}
body{margin:0;background:var(--surface-menu);color:var(--text-primary);font:14px/1.5 Inter,system-ui,"Segoe UI",sans-serif;height:100vh;display:flex;flex-direction:column}
header,footer,.identity,.tags{display:flex;align-items:center;gap:12px}
header,footer{padding:16px 24px;flex:none}
header{border-bottom:1px solid var(--border);font-weight:600}
header small{margin-left:auto}
main{padding:16px 24px;overflow:auto;overflow-wrap:anywhere;scrollbar-width:thin;scrollbar-color:var(--text-secondary) transparent}
img,.icon{width:46px;height:46px;flex:none;object-fit:contain}
.icon{border-radius:12px;background:var(--bg-active);display:grid;place-items:center;font-size:24px}
h1{font-size:17px;line-height:1.3;margin:0 0 4px}
small,p{color:var(--text-secondary);font-size:12px;margin:0}
p{margin-top:10px}
h2{font-size:14px;margin:14px 0 8px}
.tags{flex-wrap:wrap;gap:6px;font-size:12px;color:var(--text-primary)}
span{background:var(--bg-hover);border:1px solid var(--border);border-radius:6px;padding:3px 8px;max-width:100%}
aside{color:var(--text-primary);background:color-mix(in srgb,var(--warning) 12%,transparent);border-left:3px solid var(--warning);padding:9px 12px;border-radius:8px;margin-bottom:8px;font-size:13px}
footer{margin-top:auto;justify-content:flex-end;border-top:1px solid var(--border)}
a{background:var(--bg-hover);color:var(--text-primary);text-decoration:none;border-radius:8px;padding:6px 14px;min-height:34px;display:flex;align-items:center;font-weight:600;font-size:12px}
a:last-child{background:var(--button-bg);color:var(--button-text)}
a:hover{background:var(--bg-active)}a:last-child:hover{background:var(--button-hover-bg)}a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
</style></head><body>
<header>Spacron <small>Extension permissions</small></header>
<main><div class="identity">${icon ? '<img alt="" src="data:image/png;base64,' + icon + '">' : '<div class="icon">&#x1F9E9;</div>'}
<div><h1>Install ${escape(name)}?</h1><small>Version ${escape(manifest.version)}</small></div></div>
<p>${escape(source)}</p>
<h2>Website access</h2>
${broad ? '<aside>Requests access across websites, including pages where you are signed in.</aside>' : ''}
<div class="tags">${list(sites)}</div>
<h2>Browser permissions</h2><div class="tags">${list(permissions)}</div>
<p>Only install extensions you trust. These permissions apply to the selected browser profile.</p>
<p>${permissions.has('bookmarks') ? 'Bookmark features may not work in Spacron.' : 'Some Chrome features may be unavailable in Spacron.'}</p></main>
<footer><a href="https://spacron.invalid/cancel">Cancel</a><a href="https://spacron.invalid/install">Install extension</a></footer>
</body></html>`;
}

export async function approveExtension(parent: BrowserWindow, directory: string, manifest: Manifest, id?: string, theme?: unknown) {
  const colors = dialogColors(theme);
  const name = await extensionName(directory, manifest, id || path.basename(directory));
  const html = approvalHtml(manifest, name, id ? 'Chrome Web Store ID · ' + id : 'Local folder · ' + directory,
    await iconData(directory, manifest.icons), colors, await dialogFonts());
  const modal = new BrowserWindow({
    parent, modal: true, show: false, frame: false, width: 510, height: 560, resizable: false,
    backgroundColor: colors['surface-menu'], title: 'Install extension',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  });
  let approved = false;
  const closed = new Promise<boolean>(resolve => modal.once('closed', () => resolve(approved)));
  modal.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  modal.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'Escape') { event.preventDefault(); modal.close(); }
  });
  // The review page has no scripts or IPC. Only its explicit install link grants approval.
  modal.webContents.on('will-navigate', (event, target) => {
    event.preventDefault();
    approved = target === 'https://spacron.invalid/install';
    modal.close();
  });
  try {
    await modal.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    if (!modal.isDestroyed()) modal.show();
    return await closed;
  } finally {
    if (!modal.isDestroyed()) modal.destroy();
  }
}
