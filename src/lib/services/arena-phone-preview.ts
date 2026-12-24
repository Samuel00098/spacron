export type ArenaAsset = { kind: 'text'; text: string } | { kind: 'image'; uri: string } | { kind: 'folder' };

// Resolve only static assets within this output. The reader also checks canonical
// paths against the competitor's folder, including after resolving symlinks.
export async function bundleArenaPage(page: string, html: string, read: (path: string) => Promise<ArenaAsset>) {
  // Parse off-screen without a browsing context. No competitor script runs here.
  const doc = document.implementation.createHTMLDocument('');
  doc.documentElement.innerHTML = html;
  const root = /^(dist|build|out)\//i.exec(page)?.[0] ?? '';
  const cache = new Map<string, ArenaAsset | null>();
  let remaining = 3_000_000;
  async function asset(from: string, ref: string, ext: RegExp) {
    if (!ref || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return;
    let path: string;
    try {
      const url = new URL(ref.startsWith('/') ? '/' + root + ref.slice(1) : ref, 'https://arena.invalid/' + from);
      if (url.origin !== 'https://arena.invalid') return;
      path = decodeURIComponent(url.pathname.slice(1));
    } catch { return; }
    if (!ext.test(path) || path.split('/').some(p => !p || p.startsWith('.') || /[\\:]/.test(p))) return;
    if (!cache.has(path)) {
      if (cache.size >= 48 || remaining <= 0) return;
      const file = await read(path).catch(() => null);
      cache.set(path, file);
    }
    const file = cache.get(path);
    if (!file || file.kind === 'folder') return;
    const value = file.kind === 'image' ? file.uri : file.text;
    if (value.length > remaining) return;
    remaining -= value.length;
    return { path, value };
  }
  async function image(from: string, ref: string) {
    const file = await asset(from, ref, /\.(png|jpe?g|gif|webp|svg)$/i);
    if (!file) return;
    return /\.svg$/i.test(file.path) ? 'data:image/svg+xml,' + encodeURIComponent(file.value) : file.value;
  }
  async function styles(from: string, css: string) {
    let result = '', offset = 0;
    for (const match of css.matchAll(/url\(\s*['"]?([^"')\s]+)['"]?\s*\)/gi)) {
      const url = await image(from, match[1]);
      if (!url) continue;
      result += css.slice(offset, match.index) + 'url("' + url + '")';
      offset = match.index! + match[0].length;
    }
    return (result + css.slice(offset)).replace(/<\/style/gi, '<\\/style');
  }
  for (const node of Array.from(doc.querySelectorAll('link[rel~="stylesheet"],style,script[src],img[src]'))) {
    if (node.tagName === 'LINK') {
      const file = await asset(page, node.getAttribute('href')!, /\.css$/i);
      if (!file) continue;
      const style = doc.createElement('style');
      style.media = node.getAttribute('media') || 'all';
      style.textContent = await styles(file.path, file.value);
      node.replaceWith(style);
    } else if (node.tagName === 'STYLE') {
      node.textContent = await styles(page, node.textContent ?? '');
    } else if (node.tagName === 'SCRIPT') {
      const file = await asset(page, node.getAttribute('src')!, /\.m?js$/i);
      if (!file) continue;
      if (node.hasAttribute('defer') && !node.hasAttribute('async')) doc.body.append(node);
      node.removeAttribute('src');
      node.textContent = file.value.replace(/<\/script/gi, '<\\/script');
    } else {
      const uri = await image(page, node.getAttribute('src')!);
      if (uri) {
        node.removeAttribute('srcset');
        node.setAttribute('src', uri);
      }
    }
  }
  return doc.documentElement.outerHTML;
}
