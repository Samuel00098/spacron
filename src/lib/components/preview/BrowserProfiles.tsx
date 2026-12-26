import { useState } from 'react';
import { ProfileTools } from './ProfileTools';
import Dropdown from '$lib/components/shared/Dropdown';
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
  const options = profiles.map(p => ({ value: p.partition, label: p.name }));
  const open = (address: string) => {
    createPreviewBrowserTab(address, selected);
    close();
  };
  return (
    <section className="browser-profiles" aria-label="Browser profiles">
      <div className="profile-field">
        <span>Browser profile</span>
        <Dropdown ariaLabel="Browser profile" menuClassName="browser-profile-dropdown"
          value={selected} onChange={select}
          options={options.map(p => p.value === active ? { ...p, label: p.label + ' (this tab)' } : p)} />
      </div>
      <div className="profile-actions">
        <button type="button" onClick={() => open(BLANK_PREVIEW_URL)}>New tab</button>
        <button type="button" disabled={!url || url.startsWith('about:')}
          onClick={() => open(url)}>Open page in new tab</button>
      </div>
      {root && <div className="profile-field">
        <span>Default for new tabs in this project</span>
        <Dropdown ariaLabel="Default for new tabs in this project" menuClassName="browser-profile-dropdown"
          value={defaults[root] ?? sharedPartition} options={options} onChange={value => {
            try {
              setProjectProfile(root, value);
              setError('');
            } catch { setError('Could not save the project default.'); }
          }} />
      </div>}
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
      <ProfileTools key={selected} partition={selected} name={profiles.find(p => p.partition === selected)?.name ?? 'Custom'}
        url={url} open={open} />
      {error && <small role="alert">{error}</small>}
    </section>
  );
}
