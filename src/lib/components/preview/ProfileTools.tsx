import { useEffect, useState } from 'react';
import { getElectronBridge } from '$lib/platform/bridge';
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import './ProfileTools.css';

const suggestions = [
  {
    group: 'Ad blockers',
    entries: [
      ['uBlock Origin Lite', 'ddkjiahejlhfcafbddmgiahcphecmpfh'],
      ['AdGuard AdBlocker', 'bgnkhhnnamicmpeenaelnjfhikgbkllg'],
    ],
  },
  {
    group: 'More extensions',
    entries: [
      ['Dark Reader', 'eimadpbcbfnmbkopoojfekhnkhdbieeh'],
      ['React Developer Tools', 'fmkadmapgofadopljbjfkapdkoienihi'],
    ],
  },
];
const updateMessage = 'Update and restart Spacron to manage extensions.';

export function ProfileTools({
  partition,
  url,
  onManage,
}: {
  partition: string;
  url: string;
  onManage?: () => void;
}) {
  const [ready, setReady] = useState(false);
  const api = getElectronBridge()?.browser.profileTools;
  const [listing, setListing] = useState(url.startsWith('https://chromewebstore.google.com/detail/') ? url : '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [chrome, setChrome] = useState<Array<{ id: string; name: string }>>([]);
  const [items, setItems] = useState<Awaited<ReturnType<NonNullable<typeof api>>>['items']>([]);
  useEffect(() => {
    let current = true;
    api?.(partition, { action: 'list' })
      .then((result) => {
        if (current) {
          setItems(result.items);
          setReady(true);
        }
      })
      .catch((error) => {
        if (current)
          setMessage(
            /No handler registered/i.test(String(error))
              ? updateMessage
              : 'Could not read extensions. Reopen Browser settings to retry.',
          );
      });
    return () => {
      current = false;
    };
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
      setMessage(
        error instanceof Error
          ? error.message.replace(/^Error invoking remote method .*?: Error: /, '')
          : 'Operation failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  const status = !api ? updateMessage : busy ? 'Working...' : message || (!ready ? 'Loading...' : '');
  const storeId = /^https:\/\/chromewebstore\.google\.com\/detail\/(?:[^/?#]+\/)?([a-p]{32})(?:[/?#]|$)/.exec(
    url,
  )?.[1];
  const installed = items.map((item) => (
    <div key={item.id}>
      <span title={item.name}>
        {item.name}
        {!onManage && ' ' + item.version}
      </span>
      <small>{item.failed ? 'Load failed' : item.enabled ? 'Enabled' : 'Disabled'}</small>
      {item.canOpen && (
        <button
          className={onManage ? undefined : 'settings-secondary'}
          type="button"
          disabled={busy}
          onClick={() => void run('open', item.id)}
        >
          Open
        </button>
      )}
      {!onManage && (
        <>
          <button
            className={onManage ? undefined : 'settings-secondary'}
            type="button"
            onClick={() => void run('toggle', item.id)}
          >
            {item.failed ? 'Retry' : item.enabled ? 'Disable' : 'Enable'}
          </button>
          <button
            className={onManage ? undefined : 'settings-secondary'}
            type="button"
            onClick={() => void run('remove', item.id)}
          >
            Remove
          </button>
        </>
      )}
    </div>
  ));
  if (onManage)
    return (
      <div className="extension-summary">
        <div>
          <span>Extensions</span>
          <button type="button" onClick={onManage}>
            Manage
          </button>
        </div>
        {ready && storeId && !items.some((item) => item.id === storeId) && (
          <button
            type="button"
            className="store-install"
            disabled={busy}
            onClick={() => void run('store', storeId)}
          >
            Install in Spacron
          </button>
        )}
        {installed}
        {ready && !busy && !storeId && url.startsWith('https://chromewebstore.google.com/') ? (
          <small>Open an extension's page, then choose Tools &rarr; Install in Spacron.</small>
        ) : ready && !items.length && !storeId && (
          <small>None installed for this tab's profile. Choose Manage to add extensions.</small>
        )}
        {status && <small role="status">{status}</small>}
      </div>
    );

  return (
    <div className="extension-settings">
      <small role="status">{status}</small>
      <fieldset disabled={busy || !ready}>
        <section>
          <strong>Installed extensions</strong>
          {installed}
          {ready && !items.length && <small>No extensions installed for this profile.</small>}
        </section>
        <section>
          <div className="extension-line">
            <strong>Add extensions</strong>
            <div className="extension-actions">
              <button
                className="settings-secondary"
                type="button"
                onClick={() =>
                  void openUrlInPreviewPanel('https://chromewebstore.google.com/', {
                    inApp: true,
                    newTab: true,
                    partition,
                  })
                }
              >
                Chrome Web Store
              </button>
              <button className="settings-secondary" type="button" onClick={() => void run('chrome')}>
                From Chrome
              </button>
              <button className="settings-secondary" type="button" onClick={() => void run('folder')}>
                Load folder
              </button>
            </div>
          </div>
          {chrome.length > 0 && (
            <div className="profile-addon">
              <small>Install from the store using the ID from Chrome</small>
              {chrome
                .filter((c) => !items.some((item) => item.id === c.id))
                .map((c) => (
                  <button
                    className="settings-secondary"
                    type="button"
                    key={c.id}
                    title={c.id}
                    onClick={() => void run('store', c.id)}
                  >
                    Install {c.name}
                  </button>
                ))}
              <button className="settings-secondary" type="button" onClick={() => setChrome([])}>
                Close list
              </button>
            </div>
          )}
          <details className="extension-install-guide">
            <summary>How to install from the Chrome Web Store</summary>
            <ol>
              <li>Choose a browser profile above, then open the Chrome Web Store in Spacron.</li>
              <li>Open an extension's page and choose <b>Tools &rarr; Install in Spacron</b> in the browser toolbar.</li>
              <li>Review the permissions. If you trust the extension, select <b>Install extension</b>.</li>
            </ol>
            <small>You can ignore the store's &ldquo;Switch to Chrome&rdquo; banner. No Chrome sign-in is required.</small>
          </details>
          <details open={Boolean(url.startsWith('https://chromewebstore.google.com/detail/'))}>
            <summary>Install by link or ID</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run('store', listing);
              }}
            >
              <input
                aria-label="Chrome Web Store link or ID"
                placeholder="Store link or ID"
                value={listing}
                onChange={(e) => setListing(e.target.value)}
              />
              <button className="settings-secondary" disabled={!listing.trim()} type="submit">
                Install
              </button>
            </form>
          </details>
        </section>
        <section>
          <strong>Suggested extensions</strong>
          <div className="extension-grid">
            {suggestions.map(({ group, entries }) => {
              const available = entries.filter(([, id]) => !items.some((item) => item.id === id));
              return (
                available.length > 0 && (
                  <div className="extension-group" key={group}>
                    <small>{group}</small>
                    {available.map(([name, id]) => (
                      <div key={id}>
                        <span>{name}</span>
                        <button
                          className="settings-secondary"
                          type="button"
                          aria-label={'Install ' + name}
                          onClick={() => void run('store', id)}
                        >
                          Install
                        </button>
                      </div>
                    ))}
                  </div>
                )
              );
            })}
          </div>
          <small>
            Reload pages after installing. Some Chrome features, including ad blocking, may not work in Spacron.
          </small>
        </section>
        <section>
          <div className="extension-line">
            <div>
              <strong>Session cookies</strong>
              <small>Only import your own export. Cookies can grant account access.</small>
            </div>
            <button className="settings-secondary" type="button" onClick={() => void run('import')}>
              Import cookies from JSON
            </button>
          </div>
        </section>
      </fieldset>
    </div>
  );
}
