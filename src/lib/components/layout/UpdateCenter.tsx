import { useEffect, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { useUpdaterStore } from '$lib/stores/zustand/updater';
import { agentUpdates, checkAgentUpdates, installAgentUpdate, type AgentUpdatesState } from '$lib/stores/agentUpdates';
import { usageState } from '$lib/stores/usage';
import { openChangelogPage } from '$lib/services/changelog';
import { releaseHighlights } from '$lib/services/release-notes';
import { showToast } from '$lib/stores/notification';
import './UpdateCenter.css';

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** What the line under a self-updating agent says: always the current state, never a dead end. */
function vendorLine(state: AgentUpdatesState, command: string): string {
  if (state.updating.includes(command)) return 'Checking, and installing if there is a newer version…';
  if (state.waiting?.includes(command)) return 'Starts once its open terminals close, its chats finish and no other update is running.';
  const result = state.results?.[command];
  if (result?.outcome === 'current') return `Up to date. Checked at ${timeOf(result.at)}.`;
  if (result?.outcome === 'updated') return `Updated to ${result.version} at ${timeOf(result.at)}.`;
  if (result?.outcome === 'failed') return `The check failed at ${timeOf(result.at)}. Details are in your inbox.`;
  return 'Not checked yet. It installs a newer version if there is one.';
}

const HOVER_OPEN_MS = 150;
/** Long enough to cross the gap between the icon and the card. */
const HOVER_CLOSE_MS = 250;

export default function UpdateCenter() {
  const update = useUpdaterStore((s) => s.pendingUpdate);
  const appChecking = useUpdaterStore((s) => s.updateChecking);
  const downloading = useUpdaterStore((s) => s.updateDownloading);
  const progress = useUpdaterStore((s) => s.updateProgress);
  const downloaded = useUpdaterStore((s) => s.updateDownloaded);
  const installOnLaunch = useUpdaterStore((s) => s.installOnLaunch);
  const agents = useStore(agentUpdates);
  const usage = useStore(usageState);

  const [open, setOpen] = useState(false);
  // A click keeps the card up; hovering alone lets it close on leave.
  const [pinned, setPinned] = useState(false);
  // Only a check the user asked for spins the wheel.
  const [asked, setAsked] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const outdated = Object.values(agents.byCommand).filter((a) => a.updateAvailable);
  const vendorChecks = Object.values(agents.byCommand).filter(a => a.checkOnIdle && !a.updateAvailable);
  const uncheckedVendors = vendorChecks.filter((a) => !['current', 'updated'].includes(agents.results?.[a.command]?.outcome ?? ''));
  const unsupported = usage.detected.filter(d => d.installed && agents.lastCheckedAt && !agents.byCommand[d.command]);
  const unverified = Object.values(agents.byCommand).filter(a => !a.latest && !a.checkOnIdle);
  const checking = appChecking || agents.checking;
  const available = Boolean(update) || outdated.length > 0;
  const ready = Boolean(update) && downloaded;
  const nameOf = (command: string) => command === 'antigravity-runtime' ? 'Antigravity runtime'
    : usage.detected.find((d) => d.command === command)?.name || command;

  function clearHoverTimer() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }

  function close() {
    clearHoverTimer();
    setOpen(false);
    setPinned(false);
  }

  useEffect(() => clearHoverTimer, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open || version) return;
    let cancelled = false;
    void import('@tauri-apps/api/app')
      .then(({ getVersion }) => getVersion())
      .then((current) => { if (!cancelled) setVersion(current); })
      .catch((error) => console.warn('[updates] could not read the installed version', error));
    return () => { cancelled = true; };
  }, [open, version]);

  async function checkNow() {
    setCheckFailed(false);
    setAsked(true);
    try {
      await Promise.all([
        useUpdaterStore.getState().checkForUpdate().catch(() => setCheckFailed(true)),
        checkAgentUpdates(true),
      ]);
    } finally {
      setAsked(false);
    }
  }

  async function updateAll() {
    if (agents.updating.length > 0) return;
    // One at a time: they install into the same npm prefix.
    for (const agent of outdated) await installAgentUpdate(agent.command);
  }

  async function viewChangelog() {
    try {
      await openChangelogPage(update?.version);
      close();
    } catch (error) {
      console.error('Failed to open changelog:', error);
      showToast('Could not open the changelog', 'error');
    }
  }

  const updatingAgents = agents.updating.length > 0;
  // Only an update that is still to come has notes worth reading.
  const highlights = releaseHighlights(update?.body);
  const onlyVendorChecks = updatingAgents && agents.updating.every((command) => vendorChecks.some((a) => a.command === command));
  const title = downloading
    ? 'Downloading update…'
    : updatingAgents
      ? onlyVendorChecks ? 'Checking for updates…' : 'Updating agents…'
      : ready
        ? 'Update ready to install'
        : update
          ? 'Update available'
          : outdated.length
            ? outdated.length === 1 ? '1 available update' : `${outdated.length} available updates`
            : asked || checking ? 'Checking for updates…'
              : checkFailed || agents.checkFailed ? "Couldn't check for updates"
                : unsupported.length || unverified.length || uncheckedVendors.length ? 'Some agents need a manual check' : "You're up to date";
  const subtitle = update
    ? `Spacron ${update.version}`
    : version ? `Spacron ${version}` : 'Spacron';
  const label = available ? 'Review updates' : 'Check for updates';
  const hint = ready && installOnLaunch ? 'Set to install the next time Spacron opens' : '';

  return (
    <div
      className="update-center"
      ref={rootRef}
      onPointerEnter={() => {
        clearHoverTimer();
        hoverTimer.current = setTimeout(() => setOpen(true), HOVER_OPEN_MS);
      }}
      onPointerLeave={() => {
        clearHoverTimer();
        if (!pinned) hoverTimer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS);
      }}
    >
      <button
        type="button"
        className={`icon-btn update-center-btn${open ? ' active' : ''}`}
        onClick={() => {
          clearHoverTimer();
          setOpen(true);
          setPinned(true);
          if (!available && !asked && !checking && !updatingAgents) void checkNow();
        }}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={downloading || updatingAgents || asked}
      >
        {downloading && progress > 0 ? (
          <svg className="update-center-ring" width="17" height="17" viewBox="0 0 24 24" fill="none" strokeWidth="2.6" aria-hidden="true">
            <circle className="update-center-ring-track" cx="12" cy="12" r="9" />
            <circle className="update-center-ring-fill" cx="12" cy="12" r="9" pathLength="100" strokeDasharray={`${progress} 100`} transform="rotate(-90 12 12)" />
          </svg>
        ) : downloading || updatingAgents || (asked && !available) ? (
          <svg className="update-center-spin" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-6.2-8.56" />
          </svg>
        ) : ready ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9.5" />
            <path d="M12 16.5v-9" />
            <polyline points="8 11 12 7 16 11" />
          </svg>
        ) : !available ? (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 11a8 8 0 0 0-14.3-4L4 9" />
            <path d="M4 4v5h5" />
            <path d="M4 13a8 8 0 0 0 14.3 4L20 15" />
            <path d="M20 20v-5h-5" />
          </svg>
        ) : (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 4v10" />
            <polyline points="7.5 10 12 14.5 16.5 10" />
            <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
          </svg>
        )}
        {available && !downloading && !updatingAgents && <span className="update-center-dot" aria-hidden="true" />}
      </button>

      {open && (
        <div className="update-center-popover" role="dialog" aria-label="Updates">
          <div className="update-center-head">
            <div className="update-center-title" role="status">{title}</div>
            <div className="update-center-sub">{subtitle}</div>
          </div>

          {downloading && (
            <div className="update-center-progress">
              <progress className="update-center-track" max={100} value={progress || undefined} aria-label="Spacron update download" />
              {progress > 0 && <span aria-hidden="true">{progress}%</span>}
            </div>
          )}

          {update && (
            <div className="update-center-scroll">
              {highlights.items.length > 0 ? (
                <>
                  <ul className="update-center-notes">
                    {highlights.items.map((item, i) => (
                      <li key={i}>
                        {item.title && <span className="update-center-lead">{item.title}. </span>}
                        <span className="update-center-text">{item.text}</span>
                      </li>
                    ))}
                  </ul>
                  {highlights.more > 0 && <div className="update-center-more">Plus {highlights.more} more {highlights.more === 1 ? 'change' : 'changes'}.</div>}
                </>
              ) : (
                <div className="update-center-more">No notes came with this release.</div>
              )}
            </div>
          )}

          {update && !downloading && !downloaded && (
            <button type="button" className="update-center-primary" onClick={() => void useUpdaterStore.getState().downloadUpdate()}>
              Download update
            </button>
          )}
          {ready && (
            <div className="update-center-install">
              <div className="update-center-more">Installing restarts Spacron, which closes running agents and terminals.</div>
              <button type="button" className="update-center-primary" onClick={() => void useUpdaterStore.getState().installUpdate()}>
                Install now
              </button>
              <button
                type="button"
                className="update-center-action"
                disabled={installOnLaunch === update?.version}
                onClick={() => {
                  useUpdaterStore.getState().installOnNextLaunch();
                  close();
                }}
              >
                Install when Spacron reopens
              </button>
            </div>
          )}

          {outdated.length > 0 && (
            <div className="update-center-agents">
              <div className="update-center-agents-head">
                <span className="update-center-section">Agents and runtimes</span>
                {outdated.length > 1 && (
                  <button type="button" className="update-center-action" disabled={agents.updating.length > 0} onClick={() => void updateAll()}>
                    Update all
                  </button>
                )}
              </div>
              {outdated.map((agent) => {
                const busy = agents.updating.includes(agent.command);
                const waiting = agents.waiting?.includes(agent.command);
                return (
                  <div className="update-center-agent" key={agent.command}>
                    <span className="update-center-agent-name">{nameOf(agent.command)}</span>
                    <span className="update-center-agent-version">{agent.installed} → {agent.latest}</span>
                    <button
                      type="button"
                      className="update-center-action"
                      disabled={busy || waiting}
                      aria-label={`Update ${nameOf(agent.command)}`}
                      onClick={() => void installAgentUpdate(agent.command)}
                    >
                      {waiting ? 'Waiting...' : busy ? 'Updating…' : 'Update'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {vendorChecks.map(agent => (
            <div className="update-center-agents" key={agent.command}>
              <div className="update-center-agents-head">
                <span>{nameOf(agent.command)} {agent.installed}</span>
                <button type="button" className="update-center-action"
                  disabled={agents.updating.includes(agent.command) || agents.waiting?.includes(agent.command)}
                  aria-label={`Check ${nameOf(agent.command)} for updates`}
                  onClick={() => void installAgentUpdate(agent.command)}>
                  {agents.waiting?.includes(agent.command) ? 'Waiting…' : agents.updating.includes(agent.command) ? 'Checking…' : agents.results?.[agent.command] ? 'Check again' : 'Check and update'}
                </button>
              </div>
              <div className="update-center-more" role="status">{vendorLine(agents, agent.command)}</div>
            </div>
          ))}
          {unsupported.length > 0 && (
            <div className="update-center-agents">Update outside Spacron for {unsupported.map(d => d.name).join(', ')}.</div>
          )}
          {unverified.length > 0 && (
            <div className="update-center-agents">Could not verify {unverified.map(a => nameOf(a.command)).join(', ')}.</div>
          )}
          <div className="update-center-foot">
            {update && (
              <button type="button" className="update-center-link" onClick={() => void viewChangelog()}>
                Full changelog
              </button>
            )}
            {hint && <span>{hint}</span>}
            <button type="button" className="update-center-link" disabled={checking || asked || updatingAgents}
              onClick={() => void checkNow()}>Check again</button>
          </div>
        </div>
      )}
    </div>
  );
}
