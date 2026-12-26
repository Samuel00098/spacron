import { BrowserWindow } from 'electron';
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

export function approvalHtml(manifest: Manifest, name: string, source: string, icon: string) {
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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'">
<title>Install extension</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#111113;color:#f6f6f7;font:14px/1.5 "Segoe UI",sans-serif;height:100vh;display:flex;flex-direction:column}
header,footer,.identity,.tags{display:flex;align-items:center;gap:12px}
header,footer{padding:16px 24px;flex:none}
header{border-bottom:1px solid #29292d;font-weight:600}
header small{margin-left:auto}
main{padding:20px 24px;overflow:auto;overflow-wrap:anywhere}
img,.icon{width:46px;height:46px;flex:none;object-fit:contain}
.icon{border-radius:12px;background:#28282e;display:grid;place-items:center;font-size:24px}
h1{font-size:19px;line-height:1.3;margin:0 0 4px}
small,p{color:#afafb9;font-size:12px;margin:0}
p{margin-top:10px}
h2{font-size:14px;margin:18px 0 8px}
.tags{flex-wrap:wrap;gap:6px;font-size:12px;color:#dedee5}
span{background:#222226;border:1px solid #333338;border-radius:6px;padding:3px 8px;max-width:100%}
aside{color:#ffcf85;background:#2b2319;padding:9px 12px;border-radius:8px;margin-bottom:8px;font-size:13px}
footer{margin-top:auto;justify-content:flex-end;border-top:1px solid #29292d}
a{background:#29292e;color:white;text-decoration:none;border-radius:8px;padding:8px 16px;font-weight:600;font-size:13px}
a:last-child{background:#f4f4f6;color:#151517}
a:hover{opacity:.85}a:focus-visible{outline:2px solid #9ab9ff;outline-offset:2px}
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

export async function approveExtension(parent: BrowserWindow, directory: string, manifest: Manifest, id?: string) {
  const name = await extensionName(directory, manifest, id || path.basename(directory));
  const html = approvalHtml(manifest, name, id ? 'Chrome Web Store ID · ' + id : 'Local folder · ' + directory,
    await iconData(directory, manifest.icons));
  const modal = new BrowserWindow({
    parent, modal: true, show: false, frame: false, width: 510, height: 560, resizable: false,
    backgroundColor: '#111113', title: 'Install extension',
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
