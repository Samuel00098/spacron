import { useEffect, useState } from 'react';
import { getElectronBridge } from '$lib/platform/bridge';

export function ProfileTools({ partition, name, url, open }: {
  partition: string; name: string; url: string; open: (url: string) => void;
}) {
  const api = getElectronBridge()?.browser.profileTools;
  const [listing, setListing] = useState(url.startsWith('https://chromewebstore.google.com/detail/') ? url : '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [chrome, setChrome] = useState<Array<{ id: string; name: string }>>([]);
  const [items, setItems] = useState<Awaited<ReturnType<NonNullable<typeof api>>>['items']>([]);
  useEffect(() => {
    let current = true;
    api?.(partition, { action: 'list' })
      .then(result => { if (current) setItems(result.items); })
      .catch(() => { if (current) setMessage('Could not read extensions. Reopen Browser tools to retry.'); });
    return () => { current = false; };
  }, [api, partition]);

  async function run(action: Parameters<NonNullable<typeof api>>[1]['action'], value?: string) {
    if (!api || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await api(partition, { action, value });
      if (result.chrome) setChrome(result.chrome);
      setItems(result.items);
      setMessage(result.message);
    } catch (error) {
      setMessage(error instanceof Error ? error.message.replace(/^Error invoking remote method .*?: Error: /, '') : 'Operation failed.');
    } finally { setBusy(false); }
  }

  if (!api) return null;
  return (
    <details className="profile-tools" open={Boolean(listing)}>
      <summary>Extensions &amp; sessions · {name}</summary>
      <fieldset disabled={busy}>
        <small>Choose an extension in the store, then reopen Tools on its listing. You can also paste a link or Chrome extension ID.</small>
        <div className="profile-actions">
          <button type="button" onClick={() => open('https://chromewebstore.google.com/')}>Chrome Web Store</button>
          <button type="button" onClick={() => void run('chrome')}>From Chrome</button>
          <button type="button" onClick={() => void run('folder')}>Load folder</button>
        </div>
        {chrome.length > 0 && <div className="profile-addon">
          <small>Install from the store using the ID from Chrome</small>
          {chrome.filter(c => !items.some(item => item.id === c.id)).map(c =>
            <button type="button" key={c.id} title={c.id} onClick={() => void run('store', c.id)}>Install {c.name}</button>)}
          <button type="button" onClick={() => setChrome([])}>Close list</button>
        </div>}
        <form onSubmit={e => { e.preventDefault(); void run('store', listing); }}>
          <input aria-label="Chrome Web Store link or ID" placeholder="Store link or ID" value={listing}
            onChange={e => setListing(e.target.value)} />
          <button disabled={!listing.trim()} type="submit">Install</button>
        </form>
        {items.map(item => (
          <div className="profile-addon" key={item.id}>
            <strong>{item.name} · {item.version}</strong>
            <small>{item.failed ? 'Load failed' : item.enabled ? 'Enabled' : 'Disabled'}</small>
            <div className="profile-actions">
              {item.canOpen && <button type="button" onClick={() => void run('open', item.id)}>Open</button>}
              <button type="button" onClick={() => void run('toggle', item.id)}>
                {item.failed ? 'Retry' : item.enabled ? 'Disable' : 'Enable'}
              </button>
              <button type="button" onClick={() => void run('remove', item.id)}>Remove</button>
            </div>
          </div>
        ))}
        <small>Reload open pages after changes. Some Chrome features are unavailable in Electron.</small>
        <button type="button" onClick={() => void run('import')}>Import cookies from JSON</button>
        <small>Use your own export. Cookies can grant account access. Keep the file private.</small>
      </fieldset>
      <small role="status">{busy ? 'Working…' : message}</small>
    </details>
  );
}
