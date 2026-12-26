/**
 * Agent History: installed agents and past sessions, read from each supported
 * CLI's own transcripts (Orca's "Agent Session History"). It lists, resumes and
 * hands over; it never edits or deletes the CLI's files.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useStore } from '$lib/react/useStore';
import { activeProject, openProjectByPath, projects as projectsStore, recentWorkspaces } from '$lib/stores/workspace';
import { openSettings } from '$lib/stores/layout';
import { allProjectSettings, isProjectHidden, projectConfigFor } from '$lib/stores/projectSettings';
import { activateOpenProject, listOpenProjects } from '$lib/services/open-projects';
import { normalizeProjectPath } from '$lib/utils/paths';
import { HIDDEN_PROJECTS_KEY, loadPathSet } from '$lib/components/workspace/projectListPrefs';
import { worktreesByProject } from '$lib/stores/projectWorktrees';
import { accountsState, refreshAccounts } from '$lib/stores/agentAccounts';
import { usageState } from '$lib/stores/usage';
import {
  adoptHistoryChat,
  allocateVirtualStructuredPaneId,
  archiveStructuredRecord,
  createProjectListChatRecord,
  findPaneForRecord,
  recordMessageStats,
  structuredSessions,
  updateStandaloneStructuredRecord,
} from '$lib/services/structured-chat/session-store';
import { customAgents } from '$lib/stores/customAgents';
import { readTerminalTranscript, resumeArgs, transcriptAgentFor } from '$lib/services/terminal-chat';
import { showToast } from '$lib/stores/notification';
import { copyTextToClipboard } from '$lib/utils/clipboard';
import { get } from '$lib/stores/storeCompat';
import { closeBots } from '$lib/services/bots/bots';
import { showProjectListChat, showStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import { structuredChatAgentFor } from '$lib/services/structured-chat/panes';
import HistoryBrand from './HistoryBrand.tsx';
import {
  CHAT_ROW_PREFIX,
  chatRecordRows,
  continueAccounts,
  canCopyHistorySession,
  copySessionToAccount,
  historyAgentOptions,
  historyAccountIssue,
  withHistoryOwners,
  resolveHistoryFolders,
  detectHistoryAgents,
  selectedHistoryAgents,
  filterHistory,
  folderName,
  groupHistory,
  isInside,
  matchesNativeHistoryRow,
  rowTitle,
  sessionAccountLabel,
  timeAgo,
  type HistoryAgent,
  type HistoryGroup,
  type HistoryProject,
  type HistoryRow,
  type HistoryScope,
  type HistorySort,
} from '$lib/services/agent-history';
import { historyRows, refreshHistory } from '$lib/stores/agentHistory';
import './AgentHistoryTab.css';

interface Prefs {
  scope: HistoryScope;
  group: HistoryGroup;
  sort: HistorySort;
  excludedAgents: HistoryAgent[];
  hideEmpty: boolean;
}

// Kept across tab switches within a run; the panel remounts when Fleet's tab changes.
let lastPrefs: Prefs = { scope: 'projects', group: 'project', sort: 'updated', excludedAgents: [], hideEmpty: true };

const rowKey = (row: HistoryRow) => `${row.agent}:${row.account ?? "default"}:${row.id}:${row.logPath ?? ""}`;

const COLLAPSED_KEY = 'spacron_history_collapsed_groups';

function loadCollapsed(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveCollapsed(keys: Set<string>) {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...keys]));
  } catch {
    // Restricted storage: the groups simply open again next run.
  }
}

function copy(text: string, what: string) {
  void copyTextToClipboard(text).then(() => showToast(`Copied ${what}`, 'success')).catch(() => showToast(`Couldn't copy ${what}`, 'warning'));
}

const Check = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d="m2.5 6.2 2.3 2.3 4.7-5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** The panel's line icons, all drawn on the same 24px grid. */
const Icon = ({ size = 14, className, children }: { size?: number; className?: string; children: ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
    {children}
  </svg>
);

/** A sidebar project. Its id is unknown until the project has been opened once. */
interface PanelProject extends HistoryProject {
  id: string | null;
  workspaceId: string | null;
  root_path: string;
  hidden: boolean;
}

export default function AgentHistoryTab() {
  const project = useStore(activeProject);
  const allProjects = useStore(projectsStore);
  const worktrees = useStore(worktreesByProject);
  const accounts = useStore(accountsState);
  const usage = useStore(usageState);
  const custom = useStore(customAgents);
  const nativeRows = useStore(historyRows);
  const ownership = useStore(structuredSessions);
  const workspaces = useStore(recentWorkspaces);
  const configs = useStore(allProjectSettings);
  // Each sidebar project is usually its own workspace and only one is loaded, so
  // the ids of the others come from the backend's record of opened projects.
  const [knownIds, setKnownIds] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const known = await invoke<{ id: string; root_path: string }[]>('workspace_get_recent');
        if (!cancelled) setKnownIds(new Map(known.map((p) => [normalizeProjectPath(p.root_path), p.id])));
      } catch {
        // The loaded projects still have their ids.
      }
    })();
    return () => { cancelled = true; };
  }, [workspaces]);
  const projectList = useMemo<PanelProject[]>(() => {
    const loaded = new Map([...allProjects.values()].filter((p) => p.root_path).map((p) => [normalizeProjectPath(p.root_path), p]));
    const sidebar = listOpenProjects(workspaces ?? []);
    const listed = new Set(sidebar.map((p) => normalizeProjectPath(p.root_path)));
    const hiddenPaths = loadPathSet(HIDDEN_PROJECTS_KEY);
    return [
      ...sidebar,
      ...[...loaded].filter(([key]) => !listed.has(key)).map(([, p]) => ({ workspaceId: null, name: p.name, root_path: p.root_path })),
    ].map((p) => {
      const key = normalizeProjectPath(p.root_path);
      const id = loaded.get(key)?.id ?? knownIds.get(key) ?? null;
      return {
        ...p,
        id,
        name: projectConfigFor(configs, p.root_path, id).displayName || p.name,
        roots: [p.root_path, ...((id && worktrees[id]) || []).map((w) => w.path)].filter(Boolean),
        hidden: isProjectHidden(configs, p.root_path, id, hiddenPaths.has(key)),
      };
    }).sort((a, b) => b.root_path.length - a.root_path.length); // A project inside another one claims its own sessions.
  }, [workspaces, allProjects, worktrees, configs, knownIds]);
  const rows = useMemo(() => {
    const indexed = withHistoryOwners(
      resolveHistoryFolders(nativeRows ?? [], projectList.flatMap((p) => p.roots)),
      Object.values(ownership),
    );
    // Spacron's own chats fill in what no CLI transcript covers (Kimi, Hermes, ACP) or has not written yet.
    const saved = chatRecordRows(Object.values(ownership), indexed, recordMessageStats);
    return nativeRows || saved.length ? [...indexed, ...saved] : null;
  }, [nativeRows, ownership, projectList]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [prefs, setPrefsState] = useState<Prefs>(lastPrefs);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsed);
  const detecting = useRef(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const setPrefs = (patch: Partial<Prefs>) => setPrefsState((current) => (lastPrefs = { ...current, ...patch }));

  const refreshDetection = useCallback(async () => {
    if (detecting.current) return;
    detecting.current = true;
    try {
      const detected = await detectHistoryAgents();
      usageState.update((state) => ({ ...state, detected }));
    } catch (e) {
      console.warn('[history] Agent detection failed', e);
    } finally {
      detecting.current = false;
    }
  }, []);

  // Quiet by default: the list on screen stays while it is brought up to date.
  // Only the refresh button (`asked`) shows that it is working.
  const refresh = useCallback(async (asked = false) => {
    if (asked) setLoading(true);
    setError(null);
    try {
      await refreshHistory();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (asked) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    void refreshAccounts();
    void refreshDetection();
  }, [refresh, refreshDetection]);

  // Recheck PATH while this panel is visible, including after an external install.
  useEffect(() => {
    const scan = () => {
      if (document.hidden) return;
      void refreshDetection();
      void refresh();
    };
    const timer = window.setInterval(scan, 60_000);
    window.addEventListener('focus', scan);
    document.addEventListener('visibilitychange', scan);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', scan);
      document.removeEventListener('visibilitychange', scan);
    };
  }, [refresh, refreshDetection]);

  const agentOptions = useMemo(() => historyAgentOptions(usage.detected, custom, rows ?? []), [usage.detected, custom, rows]);
  const selectedAgents = useMemo(() => selectedHistoryAgents(agentOptions, prefs.excludedAgents), [agentOptions, prefs.excludedAgents]);

  // The view-options menu closes on an outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const owningProject = (row: HistoryRow) => projectList
    .flatMap((candidate) => candidate.roots.filter((root) => isInside(row.cwd, [root])).map((root) => ({ candidate, root })))
    .sort((a, b) => b.root.length - a.root.length)[0]?.candidate ?? null;

  const sidebarProjects = useMemo(() => projectList.filter((p) => !p.hidden || p.id === project?.id), [projectList, project]);
  const scope: HistoryScope = !sidebarProjects.length ? 'all' : prefs.scope === 'project' && !project ? 'projects' : prefs.scope;
  const roots = useMemo(() => {
    if (scope === 'project' && project) return [project.root_path, ...(worktrees[project.id] ?? []).map((w) => w.path)].filter(Boolean);
    return sidebarProjects.flatMap((p) => p.roots);
  }, [scope, project, worktrees, sidebarProjects]);
  const shown = useMemo(
    () => filterHistory(rows ?? [], { scope, roots, agents: selectedAgents, query, hideEmpty: prefs.hideEmpty, sort: prefs.sort }),
    [rows, prefs, scope, roots, query, selectedAgents],
  );
  const groups = useMemo(
    () => groupHistory(shown, prefs.group, projectList, accounts.accounts),
    [shown, prefs.group, projectList, accounts.accounts],
  );
  // While searching, every group stays open so a match is never hidden inside a folded one.
  const searching = query.trim().length > 0;
  const isCollapsed = (key: string) => !searching && collapsed.has(key);

  const allCollapsed = groups.length > 0 && groups.every((g) => isCollapsed(g.key));

  function toggleGroup(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      saveCollapsed(next);
      return next;
    });
  }

  function setAllGroups(fold: boolean) {
    const next = fold ? new Set(groups.map((g) => g.key)) : new Set<string>();
    saveCollapsed(next);
    setCollapsed(next);
  }

  function savedChat(row: HistoryRow) {
    const records = get(structuredSessions);
    if (row.id.startsWith(CHAT_ROW_PREFIX)) return records[row.id.slice(CHAT_ROW_PREFIX.length)];
    return Object.values(records).find((record) => matchesNativeHistoryRow(row, record));
  }

  function resumeTarget(row: HistoryRow) {
    const agent = agentOptions.find((a) => a.id === row.agent);
    const transcriptAgent = agent ? transcriptAgentFor(agent.command) : null;
    const provider = agent ? structuredChatAgentFor(agent.command) : null;
    const record = savedChat(row);
    const owner = (record?.projectId && projectList.find((p) => p.id === record.projectId)) || owningProject(row);
    let issue = historyAccountIssue(row, accounts.accounts);
    if (!issue && record) {
      if (!record.standalone && !owner) issue = 'Open this session’s project before resuming it.';
      else if (!record.standalone && !record.listChat && findPaneForRecord(record.id) !== null) {
        issue = 'Close the original session before continuing it from History.';
      }
    } else if (!issue) {
      if (row.id.startsWith(CHAT_ROW_PREFIX)) issue = 'This saved chat is no longer available.';
      else if (!row.cwd || !owner) issue = 'Open this session’s project folder before resuming it.';
      else if (!agent?.installed || !provider || !transcriptAgent || !resumeArgs(transcriptAgent, row.id)) {
        issue = 'This agent cannot resume this session in chat.';
      }
    }
    return { record, owner, provider, transcriptAgent, issue };
  }

  async function openHistoryFolder(row: HistoryRow) {
    if (busy || !row.cwd) return;
    setBusy(rowKey(row));
    try {
      await openProjectByPath(row.cwd);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function resume(row: HistoryRow, account?: { id: string; label: string }) {
    if (busy) return;
    const targetRow = account
      ? { ...row, account: account.id, accountLabel: account.label, accountLabelRecorded: true }
      : row;
    const { record, owner, provider, transcriptAgent, issue } = resumeTarget(targetRow);
    if (issue) return;
    setBusy(rowKey(row));
    try {
      let chat = record;
      if (!chat && row.cwd && owner && provider && transcriptAgent) {
        if (account) await copySessionToAccount(row, account.id);
        const transcript = await readTerminalTranscript({
          sessionId: allocateVirtualStructuredPaneId(),
          agent: transcriptAgent,
          cwd: row.cwd,
          sinceMs: 0,
          boundSessionId: row.id,
          knownRevision: null,
          account: targetRow.account === 'default' ? null : targetRow.account,
        }).catch(() => null);
        if (!transcript?.messages?.length && row.messageCount > 0) {
          showToast('The earlier messages could not be shown, but the agent still remembers this session.', 'warning');
        }
        chat = savedChat(targetRow) ?? createProjectListChatRecord({
          // A chat is only on screen in its own project.
          projectId: await activateOpenProject(owner),
          cwd: row.cwd,
          provider,
          model: row.model,
          history: {
            nativeId: row.id,
            accountId: targetRow.account ?? 'default',
            accountLabel: targetRow.accountLabel,
            title: rowTitle(row),
            items: transcript?.messages ?? [],
          },
        });
      }
      if (!chat) return;
      if (!chat.model && row.model && findPaneForRecord(chat.id) === null) {
        updateStandaloneStructuredRecord(chat.id, { model: row.model });
      }
      if (chat.archived) archiveStructuredRecord(chat.id, false);
      closeBots();
      if (chat.standalone) {
        showStandaloneStructuredChat(chat.id);
      } else if (owner) {
        const projectId = await activateOpenProject(owner);
        if (!chat.listChat) adoptHistoryChat(chat.id, projectId);
        showProjectListChat(projectId, chat.id);
      }
      if (account) void refresh();
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(null);
    }
  }

  function toggleAgent(id: HistoryAgent) {
    setPrefs({ excludedAgents: prefs.excludedAgents.includes(id) ? prefs.excludedAgents.filter((a) => a !== id) : [...prefs.excludedAgents, id] });
  }

  function renderRow(row: HistoryRow, groupLabel: string) {
    const key = rowKey(row);
    const expanded = open === key;
    const agent = agentOptions.find((a) => a.id === row.agent);
    const knownAccount = sessionAccountLabel(row, accounts.accounts);
    const accountText = knownAccount ?? 'Account not recorded';
    const accountRecorded = Boolean(knownAccount) && !knownAccount!.endsWith('(account not recorded)');
    // The row leaves out what its group heading already says and what was never recorded; the details keep all of it.
    const meta = [folderName(row.cwd), row.branch, row.model, accountRecorded ? knownAccount : null]
      .filter((part) => part && part !== groupLabel);
    if (row.messageCount > 0) meta.push(`${row.messageCount} msgs`);
    const target = resumeTarget(row);
    const others = continueAccounts(row, accounts.accounts);
    return (
      <li key={key} className={`ah-row${expanded ? ' is-open' : ''}`}>
        <button type="button" className="ah-row-toggle" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : key)}>
          <HistoryBrand command={agent?.command ?? row.agent} name={agent?.label ?? row.agent} />
          <span className="ah-row-text">
            <span className="ah-row-title">{rowTitle(row)}</span>
            {meta.length > 0 && <span className="ah-row-meta">{meta.join(' · ')}</span>}
          </span>
          <span className="ah-row-time" title={new Date(row.updatedMs).toLocaleString()}>{timeAgo(row.updatedMs)}</span>
          <Icon size={12} className={`ah-chevron${expanded ? ' open' : ''}`}><polyline points="9 6 15 12 9 18" /></Icon>
        </button>
        {expanded && (
          <div className="ah-detail">
            {row.firstPrompt && (
              <div className="ah-prompt">
                <span className="ah-field-label">First prompt</span>
                <p>{row.firstPrompt}</p>
              </div>
            )}
            <dl className="ah-fields">
              <div className="ah-field-wide"><dt className="ah-field-label">Folder</dt><dd>{row.cwd ?? 'Unknown'}</dd></div>
              {row.branch && <div><dt className="ah-field-label">Branch</dt><dd>{row.branch}</dd></div>}
              {row.model && <div><dt className="ah-field-label">Model</dt><dd>{row.model}</dd></div>}
              <div><dt className="ah-field-label">Messages</dt><dd>{row.messageCount > 0 ? row.messageCount : 'Unknown'}</dd></div>
              <div><dt className="ah-field-label">Created</dt><dd>{new Date(row.createdMs).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</dd></div>
              <div className="ah-field-wide"><dt className="ah-field-label">Account</dt><dd title={row.account ?? accountText}>{accountText}</dd></div>
            </dl>
            {target.issue && (
              <div className="ah-outside" role="note">
                {target.issue}
                {!target.owner && row.cwd && !target.record?.standalone && (
                  <button type="button" className="ah-btn" disabled={busy !== null}
                    title={row.cwd} onClick={() => void openHistoryFolder(row)}>
                    Open project folder
                  </button>
                )}
              </div>
            )}
            {row.agent === 'antigravity' && row.logPath && !canCopyHistorySession(row) && (
              <div className="ah-outside" role="note">Only Antigravity CLI chats can continue in another account.</div>
            )}
            <div className="ah-detail-actions">
              <button
                type="button"
                className="ah-btn ah-btn-primary"
                disabled={busy !== null || Boolean(target.issue)}
                onClick={() => void resume(row)}
              >
                Resume in chat
              </button>
              {row.agent === 'antigravity' && canCopyHistorySession(row) && !others.length && (
                <button type="button" className="ah-btn" disabled={busy !== null}
                  onClick={() => { closeBots(); openSettings('models'); }}>
                  Add or sign in to another Antigravity account
                </button>
              )}
              {target.provider && target.transcriptAgent && agent?.installed && others.map((account) => (
                <button
                  key={account.id}
                  type="button"
                  className="ah-btn"
                  disabled={busy !== null || !target.owner || !row.cwd}
                  onClick={() => void resume(row, account)}
                  title={`Copy the conversation to ${account.label} and open it in chat`}
                >
                  <span className="ah-btn-text">Continue in {account.id === 'default' ? `default account (${account.label})` : account.label}</span>
                </button>
              ))}
            </div>
            <div className="ah-detail-actions ah-copy-actions">
              <button type="button" className="ah-copy-btn" onClick={() => copy(row.id, 'session ID')}>Copy session ID</button>
              {knownAccount && accountRecorded && <button type="button" className="ah-copy-btn" onClick={() => copy(knownAccount, 'account')}>Copy account</button>}
              {row.logPath && <button type="button" className="ah-copy-btn" onClick={() => copy(row.logPath!, 'log path')}>Copy log path</button>}
              {row.firstPrompt && <button type="button" className="ah-copy-btn" onClick={() => copy(row.firstPrompt, 'first prompt')}>Copy first prompt</button>}
            </div>
          </div>
        )}
      </li>
    );
  }

  const total = rows?.length ?? 0;
  const allSelected = selectedAgents.length === agentOptions.length;
  return (
    <div className="ah-root">
      <header className="ah-head">
        <Icon size={16} className="ah-head-icon"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l4 2" /></Icon>
        <span className="ah-title">Session history</span>
        <button
          type="button"
          className="ah-icon-btn"
          onClick={() => setAllGroups(!allCollapsed)}
          disabled={!groups.length || searching}
          title={allCollapsed ? 'Expand all groups' : 'Collapse all groups'}
          aria-label={allCollapsed ? 'Expand all groups' : 'Collapse all groups'}
        >
          <Icon>{allCollapsed
            ? <><path d="m7 15 5 5 5-5" /><path d="m7 9 5-5 5 5" /></>
            : <><path d="m7 20 5-5 5 5" /><path d="m7 4 5 5 5-5" /></>}
          </Icon>
        </button>
        <button
          type="button"
          className={`ah-icon-btn${prefs.hideEmpty ? ' on' : ''}`}
          aria-pressed={prefs.hideEmpty}
          onClick={() => setPrefs({ hideEmpty: !prefs.hideEmpty })}
          title={prefs.hideEmpty ? 'Empty sessions are hidden. Click to show them.' : 'Hide empty sessions'}
          aria-label="Hide empty sessions"
        >
          <Icon>
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />
            {prefs.hideEmpty && <path d="m4 4 16 16" />}
          </Icon>
        </button>
        <button type="button" className="ah-icon-btn" onClick={() => { void refreshDetection(); void refresh(true); }} disabled={loading} title="Refresh session history" aria-label="Refresh session history">
          <Icon className={loading ? 'ah-spin' : ''}><path d="M21 12a9 9 0 1 1-2.6-6.4" /><path d="M21 4v5h-5" /></Icon>
        </button>
        <div className="ah-menu-wrap" ref={menuRef}>
          <button type="button" className={`ah-icon-btn${menuOpen ? ' on' : ''}`} onClick={() => setMenuOpen((v) => !v)} title="View options" aria-label="View options" aria-expanded={menuOpen} aria-haspopup="menu">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" />
            </svg>
          </button>
          {menuOpen && (
            <div className="ah-menu" role="menu">
              <div className="ah-menu-head">
                <span>Agents</span>
                <span className="ah-menu-links">
                  <button type="button" disabled={allSelected} onClick={() => setPrefs({ excludedAgents: [] })}>Select all</button>
                  <button type="button" disabled={selectedAgents.length === 0} onClick={() => setPrefs({ excludedAgents: agentOptions.map((a) => a.id) })}>Clear</button>
                </span>
              </div>
              {agentOptions.map((a) => (
                <button key={a.id} type="button" role="menuitemcheckbox" aria-checked={selectedAgents.includes(a.id)} className="ah-menu-item" onClick={() => toggleAgent(a.id)}>
                  <span className="ah-menu-tick">{selectedAgents.includes(a.id) && <Check />}</span>
                  <HistoryBrand command={a.command} name={a.label} />
                  <span>{a.label}</span>
                  <span className="ah-agent-status">{!a.installed ? 'Past sessions' : !a.indexed ? 'No reader yet' : 'Installed'}</span>
                </button>
              ))}
              <div className="ah-menu-sep" />
              <div className="ah-menu-head"><span>Group</span></div>
              {([['project', 'Project'], ['folder', 'Folder'], ['agent', 'Agent'], ['account', 'Account']] as const).map(([id, label]) => (
                <button key={id} type="button" role="menuitemradio" aria-checked={prefs.group === id} className="ah-menu-item" onClick={() => setPrefs({ group: id })}>
                  <span className="ah-menu-tick">{prefs.group === id && <span className="ah-dot" />}</span>
                  <span>{label}</span>
                </button>
              ))}
              <div className="ah-menu-sep" />
              <div className="ah-menu-head"><span>Sort</span></div>
              {([['updated', 'Last updated'], ['created', 'Created']] as const).map(([id, label]) => (
                <button key={id} type="button" role="menuitemradio" aria-checked={prefs.sort === id} className="ah-menu-item" onClick={() => setPrefs({ sort: id })}>
                  <span className="ah-menu-tick">{prefs.sort === id && <span className="ah-dot" />}</span>
                  <span>{label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </header>
      <div className="ah-filters">
        <label className="ah-search">
          <Icon><circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" /></Icon>
          <input type="search" placeholder="Search sessions" aria-label="Search sessions" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="ah-seg" role="group" aria-label="Scope">
          <button type="button" className={scope === 'project' ? 'on' : ''} onClick={() => setPrefs({ scope: 'project' })} disabled={!project} title="Only the project on screen">Current</button>
          <button type="button" className={scope === 'projects' ? 'on' : ''} onClick={() => setPrefs({ scope: 'projects', group: 'project' })} disabled={!sidebarProjects.length} title="Every project in the sidebar">Projects</button>
          <button type="button" className={scope === 'all' ? 'on' : ''} onClick={() => setPrefs({ scope: 'all', group: 'project' })} title="Every folder on this computer">All</button>
        </div>
        <span className="ah-count" title="Filtered sessions out of all loaded sessions. Scope, agents, search, and Hide empty sessions affect this count.">{rows ? `${shown.length} of ${total}` : ''}</span>
      </div>

      <div className="ah-list">
        {error && <div className="ah-note ah-error">Couldn't read session history: {error}</div>}
        {!error && rows && !shown.length && (
          <div className="ah-note">
            {total === 0 ? 'No sessions found yet. Installed agents appear in View options; supported transcripts appear here after a session runs.' : selectedAgents.length === 0 ? 'No agents selected.' : 'No sessions match these filters.'}
          </div>
        )}
        {!rows && !error && <div className="ah-note">Scanning transcripts…</div>}
        {groups.map((group) => (
          <section key={group.key} className="ah-group">
            <h3 className="ah-group-label">
              <button type="button" className="ah-group-toggle" aria-expanded={!isCollapsed(group.key)} onClick={() => toggleGroup(group.key)} title={isCollapsed(group.key) ? 'Expand' : 'Collapse'}>
                <svg className={`ah-chevron${isCollapsed(group.key) ? '' : ' open'}`} width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18" /></svg>
                <span className="ah-group-name">{group.label}</span>
                <span className="ah-group-count">{group.rows.length}</span>
              </button>
            </h3>
            {!isCollapsed(group.key) && <ul className="ah-rows">{group.rows.map((row) => renderRow(row, group.label))}</ul>}
          </section>
        ))}
      </div>
    </div>
  );
}
