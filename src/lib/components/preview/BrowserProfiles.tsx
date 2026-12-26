import { useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { browserProfiles, createBrowserProfile, setProjectProfile, sharedPartition } from '$lib/stores/browserProfiles';
import { BLANK_PREVIEW_URL, createPreviewBrowserTab } from '$lib/stores/preview';

export function BrowserProfiles({ root, active, url, close }: {
  root?: string; active: string; url: string; close: () => void;
}) {
  const { items, defaults } = useStore(browserProfiles);
  const [selected, select] = useState(active);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const profiles = [{ name: 'Default', partition: sharedPartition }, ...items];
  const open = (address: string) => {
    createPreviewBrowserTab(address, selected);
    close();
  };
  return (
    <section className="browser-profiles" aria-label="Browser profiles">
      <label>Browser profile
        <select value={selected} onChange={e => select(e.target.value)}>
          {profiles.map(p => <option key={p.partition} value={p.partition}>
            {p.name}{p.partition === active ? ' (this tab)' : ''}
          </option>)}
        </select>
      </label>
      <div>
        <button type="button" onClick={() => open(BLANK_PREVIEW_URL)}>New tab</button>
        <button type="button" disabled={!url || url.startsWith('about:')}
          onClick={() => open(url)}>Open page in new tab</button>
      </div>
      {root && <label>Default for new tabs in this project
        <select value={defaults[root] ?? sharedPartition} onChange={e => {
          try {
            setProjectProfile(root, e.target.value);
            setError('');
          } catch { setError('Could not save the project default.'); }
        }}>
          {profiles.map(p => <option key={p.partition} value={p.partition}>{p.name}</option>)}
        </select>
      </label>}
      <form onSubmit={event => {
        event.preventDefault();
        try {
          select(createBrowserProfile(name));
          setName('');
          setError('');
        } catch (err) { setError(err instanceof Error ? err.message : 'Could not create profile.'); }
      }}>
        <input aria-label="New profile name" placeholder="New profile name" maxLength={40}
          value={name} onChange={e => setName(e.target.value)} />
        <button type="submit" disabled={!name.trim()}>Create</button>
      </form>
      {error && <small role="alert">{error}</small>}
    </section>
  );
}
