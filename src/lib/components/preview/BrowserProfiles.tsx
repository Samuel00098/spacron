import { useState } from 'react';
import { useLayoutStore } from '$lib/stores/zustand/layout';
import { ProfileTools } from './ProfileTools';
import Dropdown from '$lib/components/shared/Dropdown';
import { useStore } from '$lib/react/useStore';
import { browserProfiles, setProjectProfile, sharedPartition } from '$lib/stores/browserProfiles';
import { BLANK_PREVIEW_URL, createPreviewBrowserTab } from '$lib/stores/preview';

export function BrowserProfiles({ root, active, url, close }: {
  root?: string; active: string; url: string; close: () => void;
}) {
  const { items, defaults } = useStore(browserProfiles);
  const [selected, select] = useState(active);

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
        <span>Open with</span>
        <Dropdown ariaLabel="Browser profile" menuClassName="browser-profile-dropdown"
          value={selected} onChange={select}
          options={options} />
      </div>
      {root && <div className="profile-field">
        <span>Project default</span>
        <Dropdown ariaLabel="Default for new tabs in this project" menuClassName="browser-profile-dropdown"
          value={defaults[root] ?? sharedPartition} options={options} onChange={value => {
            try {
              setProjectProfile(root, value);
              setError('');
            } catch { setError('Could not save the project default.'); }
          }} />
      </div>}
      <div className="profile-actions">
        <button type="button" onClick={() => open(BLANK_PREVIEW_URL)}>New tab</button>
        <button type="button" disabled={!url || url.startsWith('about:')} aria-label="Open page in new tab"
          title="Open page in new tab" onClick={() => open(url)}>Open copy</button>
      </div>
      <ProfileTools key={active} partition={active} url={url} onManage={() => {
        close();
        useLayoutStore.getState().openSettings('browser');
      }} />
      {error && <small role="alert">{error}</small>}
    </section>
  );
}
