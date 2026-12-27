import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '$lib/react/useStore';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import {
  usageState,
  usageFocus,
  closeUsagePanel,
  refreshUsage,
  hasNumbers,
  percentLeft,
  type UsageStatus,
} from '$lib/stores/usage';
import {
  accountsState,
  accountsFor,
  connectWebSession,
  refreshAccounts,
  isWebSessionProvider,
} from '$lib/stores/agentAccounts';
import UsageMeter from './UsageMeter';
import ResetCredits from './ResetCredits';
import AccountSwitcher from './AccountSwitcher';
import { openSettings } from '$lib/stores/layout';
import type { SettingsTab } from '$lib/types/layout';
import './UsagePanel.css';

/**
 * What to say when a provider has no numbers.
 *
 * Every one of these is a different fix, which is exactly why they are separate
 * states rather than one empty bar: "log in" and "run the CLI once" and "we
 * can't read this one" are not interchangeable advice.
 */
const STATUS_NOTE: Record<Exclude<UsageStatus, 'ok'>, string> = {
  // Defensive only: `installedProviders` in the store drops these first.
  notInstalled: 'Not installed',
  signedOut: 'Not signed in',
  expired: 'Session expired. Run the CLI once to sign back in.',
  // Web-session providers get their own wording below: "run the CLI once" would
  // send the user somewhere that cannot fix it.
  notConnected: 'Connect your account to read its limits',
  // Describes what *Spacron* reads, not what the vendor offers. The earlier
  // wording ("this CLI doesn't publish a usage endpoint") was a claim about the
  // provider, and it was false for Grok and Gemini — both publish one and both
  // are now read. Never assert absence on the vendor's behalf.
  unsupported: "Signed in, but Spacron doesn't read usage for this CLI yet",
  error: 'Could not read usage',
};

function relativeAge(fetchedAt: number, now: number): string {
  const mins = Math.floor(Math.max(0, now / 1000 - fetchedAt) / 60);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
}

/** Everything about one agent's limits, opened above its ring in the sidebar. */
export default function UsagePanel() {
  const focus = useStore(usageFocus);
  const { providers, loading, lastFetchedAt } = useStore(usageState);
  const accounts = useStore(accountsState);
  const panelRef = useRef<HTMLElement>(null);
  const [position, setPosition] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null);
  const open = focus !== null;

  // Accounts and linked sessions change far less often than the meters, so they
  // load when the panel opens rather than on the usage poll.
  useEffect(() => {
    if (open) void refreshAccounts();
  }, [open]);

  // Before paint, so the panel never shows in the wrong place first.
  useLayoutEffect(() => {
    if (!focus) return;
    const place = () => {
      // An agent picked from the "+N" tray has no ring in the footer itself.
      const ring = [...document.querySelectorAll<HTMLElement>('.usage-dock [data-usage-ring]')]
        .find((element) => element.dataset.usageRing === focus);
      const rect = (ring ?? document.querySelector<HTMLElement>('.usage-dock-all, .usage-dock'))?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(420, window.innerWidth - 24);
      setPosition({
        left: Math.max(12, Math.min(rect.left - 6, window.innerWidth - width - 12)),
        bottom: window.innerHeight - rect.top + 8,
        maxHeight: Math.min(560, rect.top - 20),
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [focus]);

  // Not modal: it must not trap Tab or swallow app shortcuts.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closeUsagePanel();
    }
    function onPointerDown(e: PointerEvent) {
      const target = e.target instanceof Element ? e.target : null;
      if (target && panelRef.current?.contains(target)) return;
      // The rings toggle on their own click; closing here too would reopen it.
      if (target?.closest('[data-usage-toggle]')) return;
      closeUsagePanel();
    }
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);

  const provider = providers.find((entry) => entry.provider === focus);
  if (!provider || !position) return null;

  const now = Date.now();
  const agentAccounts = accountsFor(accounts, provider.provider);
  // Web-session agents reconnect here; "run the CLI once" could not fix them.
  const needsConnect = isWebSessionProvider(accounts, provider.provider)
    && (provider.status === 'notConnected' || provider.status === 'expired');
  const connecting = accounts.connecting === provider.provider;
  const goTo = (tab: SettingsTab) => { closeUsagePanel(); openSettings(tab); };

  return createPortal(
    <aside
      key={provider.provider}
      ref={panelRef}
      className="usage-detail-popover"
      role="dialog"
      aria-label={`${provider.name} usage details`}
      style={position}
    >
      <header className="usage-detail-head">
        <span className="usage-detail-mark"><AgentBrandMark command={provider.command} name={provider.name} /></span>
        <span className="usage-detail-provider">{provider.name}{provider.plan ? ` · ${provider.plan}` : ''}</span>
        <span className="usage-detail-updated">{lastFetchedAt > 0 ? `Updated ${relativeAge(lastFetchedAt / 1000, now)}` : ''}</span>
        <button className="usage-refresh" type="button" onClick={() => void refreshUsage(true)} disabled={loading} aria-label="Refresh usage" title="Refresh">
          <svg className={loading ? 'is-spinning' : undefined} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.6 9A7 7 0 0 1 18 6l2 2M4 16l2 2a7 7 0 0 0 12.4-3" />
          </svg>
        </button>
        <button className="usage-detail-close" type="button" onClick={closeUsagePanel} aria-label="Close usage details">×</button>
      </header>
      {provider.account && <p className="usage-detail-account-label">{provider.account}</p>}
      {hasNumbers(provider) ? (
        <div className="usage-detail-meters">
          {provider.windows.map((window) => <UsageMeter key={window.label} window={window} credits={provider.resetCreditsAvailable} now={now} />)}
          {provider.note && <p className="usage-row-note">{provider.note}</p>}
        </div>
      ) : (
        <p className="usage-detail-status">
          {needsConnect && provider.status === 'expired'
            ? 'Session expired'
            : provider.error ?? provider.note ?? (provider.status === 'ok' ? 'No usage data available' : STATUS_NOTE[provider.status])}
          {needsConnect && (
            <button type="button" className="usage-row-connect" onClick={() => void connectWebSession(provider.provider)} disabled={connecting}>
              {connecting ? 'Waiting for sign-in…' : provider.status === 'expired' ? 'Reconnect' : 'Connect'}
            </button>
          )}
        </p>
      )}
      <ResetCredits provider={provider} now={now} className="usage-detail-credits" />
      {agentAccounts.length > 0 && (
        <section className="usage-detail-accounts">
          <div className="usage-detail-section-head"><span aria-hidden="true" /><span>Accounts</span><span>Left</span></div>
          {agentAccounts.map((account) => (
            <div className={`usage-detail-account${account.active ? ' active' : ''}`} key={account.id}>
              <span aria-hidden="true">{account.active ? '✓' : ''}</span>
              <span>{account.id === 'default' ? 'System default' : account.label}</span>
              {account.active && hasNumbers(provider) && <span>{Math.min(...provider.windows.map(percentLeft))}%</span>}
            </div>
          ))}
        </section>
      )}
      <footer className="usage-detail-manage">
        <button type="button" className="usage-detail-manage-link" onClick={() => goTo('stats')}>Usage history</button>
        <button type="button" className="usage-detail-manage-link" onClick={() => goTo('models')}>Manage accounts</button>
        <AccountSwitcher provider={provider.provider} accounts={accounts} />
      </footer>
    </aside>,
    document.body,
  );
}
