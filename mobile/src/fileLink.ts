// The desktop also checks the resolved path, including any symbolic links.
export function fileLink(href:string, root='', current=''):string | undefined {
  let path:string;
  try { path = decodeURIComponent(href.split(/[?#]/)[0]).replace(/\\/g,'/'); }
  catch { return; }
  if (!path) return;
  path = path.replace(/^file:\/\/\/(?=[a-z]:)/i,'').replace(/^file:\/\//i,'');
  const prefix = root.replace(/\\/g,'/').replace(/\/+$/,'')+'/';
  const match = /^[a-z]:/i.test(prefix) ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix);
  const absolute = root && match;
  if (absolute) path = path.slice(prefix.length);
  else if (/^\/|^[a-z][\w+.-]*:/i.test(path)) return;
  const parts = absolute ? [] : current.split('/').slice(0,-1);
  for (const part of path.replace(/:\d+(?::\d+)?$/,'').split('/')) {
    if (part==='..') { if (!parts.pop()) return; }
    else if (part && part!=='.') parts.push(part);
  }
  return parts.join('/');
}
