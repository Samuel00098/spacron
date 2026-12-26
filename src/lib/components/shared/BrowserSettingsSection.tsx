import { useState, useCallback } from 'react';
import { useStore } from '$lib/react/useStore';
import { isElectronRuntime } from '$lib/platform/bridge';
import { browserSearchEngines, resolveBrowserSearchEngine, type BrowserSearchEngine } from '$lib/services/browser-search';
import {
  browserDefaultPort,
  browserPreferredHost,
  browserThemeMode,
  browserSearchEngine,
  browserOpenLinksIn,
  browserOpenLinksInBackground,
  browserDesignModeAutoScreenshot,
  browserDesignModeIncludeStyles,
  browserDesignModeIncludeHtml,
  browserDesignModeMaxHtmlLength,
  browserConsoleAutoOpenOnError,
  browserConsolePreserveLog,
  browserDefaultZoom,
  browserDefaultViewport,
  type BrowserThemeMode,
  type BrowserLinkRouting,
} from '$lib/stores/settings';
import { ProfileTools } from '../preview/ProfileTools';
import { browserProfiles, createBrowserProfile, sharedPartition, storagePartition } from '$lib/stores/browserProfiles';
import { activePreviewTabId, currentUrl, previewTabs, clearPreviewData } from '$lib/stores/preview';
import { clearBrowsingHistory } from '$lib/stores/previewHistory';
import { showToast } from '$lib/stores/notification';
import Dropdown, { type DropdownOption } from './Dropdown';

function ExtensionSettings() {
  const { items } = useStore(browserProfiles);
  const active = useStore(activePreviewTabId);
  const tabs = useStore(previewTabs);
  const url = useStore(currentUrl);
  const [partition, select] = useState(() => storagePartition(tabs.find(tab => tab.id === active)?.partition));
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  return (
    <Section title="Profiles & Extensions">
      <SettingRow title="Browser profile" detail="Extensions and cookies apply to the selected profile.">
        <div className="extension-profile-controls">
          <SettingSelect ariaLabel="Extension profile" value={partition} onChange={select}
            options={[{ label: 'Default', value: sharedPartition }, ...items.map(p => ({ label: p.name, value: p.partition }))]} />
          <button type="button" className="settings-secondary" aria-expanded={creating}
            onClick={() => { setCreating(!creating); setError(''); }}>{creating ? 'Cancel' : '+ New profile'}</button>
        </div>
      </SettingRow>
      {creating && <div className="extension-settings extension-create">
        <form onSubmit={event => {
          event.preventDefault();
          try {
            select(createBrowserProfile(name));
            setCreating(false);
            setName('');
            setError('');
          } catch (err) { setError(err instanceof Error ? err.message : 'Could not create profile.'); }
        }}>
          <input aria-label="New profile name" placeholder="New profile name" maxLength={40}
            value={name} onChange={e => setName(e.target.value)} />
          <button className="settings-secondary" type="submit" disabled={!name.trim()}>Create profile</button>
        </form>
        {error && <small role="alert">{error}</small>}
      </div>}
      <ProfileTools key={partition} partition={partition} url={url} />
    </Section>
  );
}

function SettingSelect({ value, options, onChange, ariaLabel }: {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
}) {
  return <div className="browser-settings-select"><Dropdown value={value} options={options} onChange={onChange} ariaLabel={ariaLabel} menuClassName="browser-settings-dropdown" /></div>;
}

function settingsSearchKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

function SettingRow({
  title,
  searchKey,
  detail,
  children,
}: {
  title: string | React.ReactNode;
  searchKey?: string;
  detail?: string;
  children: React.ReactNode;
}) {
  const key = searchKey ?? (typeof title === 'string' ? settingsSearchKey(title) : '');
  return (
    <div className="settings-control-row" data-settings-key={key}>
      <div className="settings-control-copy">
        <span>{title}</span>
        {detail && <small>{detail}</small>}
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="settings-card" data-settings-section={settingsSearchKey(title)}>
      <h3>{title}</h3>
      <div className="settings-card-body">{children}</div>
    </section>
  );
}

function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`settings-toggle${checked ? ' active' : ''}`}
      disabled={disabled}
      style={disabled ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
      onClick={() => onChange(!checked)}
      aria-label={label}
      aria-pressed={checked}
    >
      <span />
    </button>
  );
}

export default function BrowserSettingsSection() {
  const defaultPort = useStore(browserDefaultPort);
  const preferredHost = useStore(browserPreferredHost);
  const themeMode = useStore(browserThemeMode);
  const searchEngine = useStore(browserSearchEngine);
  const openLinksIn = useStore(browserOpenLinksIn);
  const openLinksInBackground = useStore(browserOpenLinksInBackground);
  const autoScreenshot = useStore(browserDesignModeAutoScreenshot);
  const includeStyles = useStore(browserDesignModeIncludeStyles);
  const includeHtml = useStore(browserDesignModeIncludeHtml);
  const maxHtmlLength = useStore(browserDesignModeMaxHtmlLength);
  const consoleAutoOpen = useStore(browserConsoleAutoOpenOnError);
  const consolePreserveLog = useStore(browserConsolePreserveLog);
  const defaultZoom = useStore(browserDefaultZoom);
  const defaultViewport = useStore(browserDefaultViewport);

  const [clearingCache, setClearingCache] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);

  const handleClearCache = useCallback(async () => {
    setClearingCache(true);
    try {
      await clearPreviewData();
    } finally {
      setClearingCache(false);
    }
  }, []);

  const handleClearHistory = useCallback(() => {
    setClearingHistory(true);
    try {
      clearBrowsingHistory();
      showToast('Browsing history cleared', 'success');
    } finally {
      setClearingHistory(false);
    }
  }, []);

  const handleResetDefaults = useCallback(() => {
    browserDefaultPort.set(3000);
    browserPreferredHost.set('localhost');
    browserThemeMode.set('system');
    browserSearchEngine.set('default');
    browserOpenLinksIn.set('preview');
    browserOpenLinksInBackground.set(false);
    browserDesignModeAutoScreenshot.set(true);
    browserDesignModeIncludeStyles.set(true);
    browserDesignModeIncludeHtml.set(true);
    browserDesignModeMaxHtmlLength.set(2000);
    browserConsoleAutoOpenOnError.set(false);
    browserConsolePreserveLog.set(false);
    browserDefaultZoom.set('fit');
    browserDefaultViewport.set('desktop');
    showToast('Browser settings reset to defaults', 'success');
  }, []);

  return (
    <>
      <Section title="Search">
        <SettingRow title="Search engine" detail="Used when you search from the browser address bar.">
          <SettingSelect
            ariaLabel="Search engine"
            value={searchEngine}
            onChange={(value) => browserSearchEngine.set(value as BrowserSearchEngine)}
            options={[
              { value: 'default', label: `Default (${resolveBrowserSearchEngine('default', isElectronRuntime()).label})` },
              ...Object.entries(browserSearchEngines).map(([value, { label }]) => ({ value, label })),
            ]}
          />
        </SettingRow>
      </Section>
      {isElectronRuntime() && <ExtensionSettings />}

      <Section title="Dev server & Connection">
        <SettingRow
          title="Default port"
          detail="The local dev port Spacron defaults to when opening a project or starting preview."
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <input
              type="number"
              min={1}
              max={65535}
              value={defaultPort || ''}
              onChange={(e) => {
                const val = parseInt(e.target.value, 10);
                if (!isNaN(val) && val > 0 && val <= 65535) {
                  browserDefaultPort.set(val);
                }
              }}
              style={{
                width: '84px',
                padding: '6px 8px',
                borderRadius: '6px',
                border: '1px solid var(--border)',
                background: 'var(--bg-secondary)',
                color: 'var(--text-primary)',
                fontSize: '13px',
              }}
            />
            <div style={{ display: 'flex', gap: '4px' }}>
              {[3000, 5173, 8000, 8080].map((port) => (
                <button
                  key={port}
                  type="button"
                  onClick={() => browserDefaultPort.set(port)}
                  className="settings-secondary"
                  style={{
                    padding: '3px 7px',
                    fontSize: '11px',
                    fontWeight: defaultPort === port ? 600 : 400,
                    borderColor: defaultPort === port ? 'var(--accent)' : undefined,
                    color: defaultPort === port ? 'var(--accent)' : undefined,
                  }}
                >
                  {port}
                </button>
              ))}
            </div>
          </div>
        </SettingRow>

        <SettingRow
          title="Preferred local host"
          detail="Host format used when building preview addresses."
        >
          <SettingSelect value={preferredHost} onChange={(value) => browserPreferredHost.set(value as 'localhost' | '127.0.0.1')} ariaLabel="Preferred local host" options={[
            { value: 'localhost', label: 'localhost' },
            { value: '127.0.0.1', label: '127.0.0.1' },
          ]} />
        </SettingRow>
      </Section>

      <Section title="Appearance & Themes">
        <SettingRow
          title="Browser color scheme"
          detail="Open pages reload when the browser switches between light and dark. Choose a fixed mode to keep it independent of the app."
        >
          <SettingSelect value={themeMode} onChange={(value) => browserThemeMode.set(value as BrowserThemeMode)} ariaLabel="Browser color scheme" options={[
            { value: 'system', label: 'Follow application theme' },
            { value: 'light', label: 'Force light mode' },
            { value: 'dark', label: 'Force dark mode' },
          ]} />
        </SettingRow>

        <SettingRow
          title="Default device viewport"
          detail="Initial device emulation size when opening preview."
        >
          <SettingSelect value={defaultViewport} onChange={browserDefaultViewport.set} ariaLabel="Default device viewport" options={[
            { value: 'desktop', label: 'Desktop (1280 × 800)' },
            { value: 'phone', label: 'Phone (iPhone 14 / 15 · 393 × 852)' },
            { value: 'tablet', label: 'Tablet (iPad · 820 × 1180)' },
          ]} />
        </SettingRow>

        <SettingRow
          title="Default zoom"
          detail="Initial zoom scale for preview viewports."
        >
          <SettingSelect value={defaultZoom} onChange={browserDefaultZoom.set} ariaLabel="Default zoom" options={[
            { value: 'fit', label: 'Auto-fit to panel' },
            { value: '100', label: '100% (Actual size)' },
            { value: '75', label: '75%' },
            { value: '50', label: '50%' },
          ]} />
        </SettingRow>
      </Section>

      <Section title="Design Mode">
        <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
          Visual inspection that connects page elements directly to your AI coding agents, removing ambiguity from frontend UI edits.
        </p>

        <SettingRow
          title="Auto-capture element screenshots"
          detail="Automatically captures a cropped visual snapshot when clicking an element in Design Mode."
        >
          <Toggle
            label="Auto-capture element screenshots"
            checked={autoScreenshot}
            onChange={browserDesignModeAutoScreenshot.set}
          />
        </SettingRow>

        <SettingRow
          title="Include computed CSS styles"
          detail="Packages essential layout, spacing, colors, and typography into the element context."
        >
          <Toggle
            label="Include computed CSS styles"
            checked={includeStyles}
            onChange={browserDesignModeIncludeStyles.set}
          />
        </SettingRow>

        <SettingRow
          title="Include raw HTML snippet"
          detail="Includes the element's outerHTML snippet in the prompt sent to the AI agent."
        >
          <Toggle
            label="Include raw HTML snippet"
            checked={includeHtml}
            onChange={browserDesignModeIncludeHtml.set}
          />
        </SettingRow>

        <SettingRow
          title="Max HTML snippet characters"
          detail="Upper character limit for the included HTML snippet to keep prompts concise."
        >
          <SettingSelect value={String(maxHtmlLength)} onChange={(value) => browserDesignModeMaxHtmlLength.set(Number(value))} ariaLabel="Max HTML snippet length" options={[
            { value: '1000', label: '1,000 characters' },
            { value: '2000', label: '2,000 characters (Recommended)' },
            { value: '3000', label: '3,000 characters' },
            { value: '5000', label: '5,000 characters' },
          ]} />
        </SettingRow>
      </Section>

      <Section title="Link routing & Tabs">
        {!isElectronRuntime() && (
          <SettingRow
            title="Open web links in"
            detail="Where links clicked in terminal sessions or agent chats are opened."
          >
            <SettingSelect value={openLinksIn} onChange={(value) => browserOpenLinksIn.set(value as BrowserLinkRouting)} ariaLabel="Open web links in" options={[
              { value: 'preview', label: 'Built-in Preview Browser' },
              { value: 'external', label: 'System Default Browser' },
            ]} />
          </SettingRow>
        )}

        <SettingRow
          title="Open in background"
          detail="Open clicked links in background tabs without immediately stealing focus."
        >
          <Toggle
            label="Open in background"
            checked={openLinksInBackground}
            onChange={browserOpenLinksInBackground.set}
          />
        </SettingRow>
      </Section>

      <Section title="Console & Diagnostics">
        <SettingRow
          title="Auto-open on error"
          detail="Automatically open the preview console drawer when JavaScript errors occur."
        >
          <Toggle
            label="Auto-open console on error"
            checked={consoleAutoOpen}
            onChange={browserConsoleAutoOpenOnError.set}
          />
        </SettingRow>

        <SettingRow
          title="Preserve log"
          detail="Keep console logs across page reloads and internal navigations."
        >
          <Toggle
            label="Preserve log"
            checked={consolePreserveLog}
            onChange={browserConsolePreserveLog.set}
          />
        </SettingRow>
      </Section>

      <Section title="Data, Cache & History">
        <SettingRow
          title="Browser cookies & cache"
          detail="Clear Default profile site data and sign-ins. For other profiles, use Browser tools in the tab."
        >
          <button
            type="button"
            className="settings-secondary"
            onClick={handleClearCache}
            disabled={clearingCache}
          >
            {clearingCache ? 'Clearing…' : 'Clear cookies & cache'}
          </button>
        </SettingRow>

        <SettingRow
          title="Browsing history"
          detail="Clear browsing history for the Default profile."
        >
          <button
            type="button"
            className="settings-secondary"
            onClick={handleClearHistory}
            disabled={clearingHistory}
          >
            {clearingHistory ? 'Clearing…' : 'Clear history'}
          </button>
        </SettingRow>

        <div className="settings-action-row" style={{ marginTop: '16px' }}>
          <button
            type="button"
            className="settings-secondary"
            onClick={handleResetDefaults}
          >
            Reset browser settings to defaults
          </button>
        </div>
      </Section>
    </>
  );
}
