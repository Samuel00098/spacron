/**
 * Agent History: installed agents and past sessions, read from each supported
 * CLI's own transcripts (Orca's "Agent Session History"). It lists, resumes and
 * hands over; it never edits or deletes the CLI's files.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { activeProject, projects as projectsStore } from '$lib/stores/workspace';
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
import { get } from '$lib/stores/storeCompat';
import { closeBots } from '$lib/services/bots/bots';
import { showProjectListChat, showStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import { structuredChatAgentFor } from '$lib/services/structured-chat/panes';
import HistoryBrand from './HistoryBrand.tsx';
import HandoffHistoryModal from './HandoffHistoryModal.tsx';
import {
  CHAT_ROW_PREFIX,
  chatRecordRows,
  continueAccounts,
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
let lastPrefs: Prefs = { scope: 'project', group: 'project', sort: 'updated', excludedAgents: [], hideEmpty: true };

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
  void navigator.clipboard?.writeText(text).then(() => showToast(`Copied ${what}`, 'success')).catch(() => showToast(`Couldn't copy ${what}`, 'warning'));
}

const Check = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d="m2.5 6.2 2.3 2.3 4.7-5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export default function AgentHistoryTab() {
  const project = useStore(activeProject);
  const allProjects = useStore(projectsStore);
  const worktrees = useStore(worktreesByProject);
  const accounts = useStore(accountsState);
  const usage = useStore(usageState);
  const custom = useStore(customAgents);
  const nativeRows = useStore(historyRows);
  const ownership = useStore(structuredSessions);
  const rows = useMemo(() => {
    const indexed = withHistoryOwners(resolveHistoryFolders(nativeRows ?? [],
      [...allProjects.values()].flatMap((p) => [p.root_path, ...(worktrees[p.id] ?? []).map((w) => w.path)]).filter(Boolean),
    ), Object.values(ownership));
    // Spacron's own chats fill in what no CLI transcript covers (Kimi, Hermes, ACP) or has not written yet.
    const saved = chatRecordRows(Object.values(ownership), indexed, recordMessageStats);
    return nativeRows || saved.length ? [...indexed, ...saved] : null;
  }, [nativeRows, ownership, allProjects, worktrees]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [prefs, setPrefsState] = useState<Prefs>(lastPrefs);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsed);
  const [handoffRow, setHandoffRow] = useState<HistoryRow | null>(null);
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

  const roots = useMemo(() => {
    if (!project) return [];
    return [project.root_path, ...(worktrees[project.id] ?? []).map((w) => w.path)].filter(Boolean);
  }, [project, worktrees]);

  const projectList = useMemo<(HistoryProject & { id: string })[]>(
    () => [...allProjects.values()]
      .filter((p) => p.root_path)
      .map((p) => ({ id: p.id, name: p.name, roots: [p.root_path, ...(worktrees[p.id] ?? []).map((w) => w.path)] })),
    [allProjects, worktrees],
  );

  const resumable = (row: HistoryRow) => isInside(row.cwd, roots);
  const owningProject = (row: HistoryRow) => projectList
    .flatMap((candidate) => candidate.roots.filter((root) => isInside(row.cwd, [root])).map((root) => ({ candidate, root })))
    .sort((a, b) => b.root.length - a.root.length)[0]?.candidate ?? null;

  const scope = project ? prefs.scope : 'all';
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
    const projectId = record?.projectId ?? owningProject(row)?.id;
    let issue = historyAccountIssue(row, accounts.accounts);
    if (!issue && record) {
      if (!record.standalone && !projectId) issue = 'Open this session’s project before resuming it.';
      else if (!record.standalone && !record.listChat && findPaneForRecord(record.id) !== null) {
        issue = 'Close the original session before continuing it from History.';
      }
    } else if (!issue) {
      if (row.id.startsWith(CHAT_ROW_PREFIX)) issue = 'This saved chat is no longer available.';
      else if (!row.cwd || !projectId) issue = 'Open this session’s project folder before resuming it.';
      else if (!agent?.installed || !provider || !transcriptAgent || !resumeArgs(transcriptAgent, row.id)) {
        issue = 'This agent cannot resume this session in chat.';
      }
    }
    return { record, projectId, provider, transcriptAgent, issue };
  }

  async function resume(row: HistoryRow, account?: { id: string; label: string }) {
    if (busy) return;
    const targetRow = account
      ? { ...row, account: account.id, accountLabel: account.label, accountLabelRecorded: true }
      : row;
    const { record, projectId, provider, transcriptAgent, issue } = resumeTarget(targetRow);
    if (issue) return;
    setBusy(rowKey(row));
    try {
      let chat = record;
      if (!chat && row.cwd && projectId && provider && transcriptAgent) {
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
        chat = savedChat(targetRow) ?? createProjectListChatRecord({
          projectId,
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
      } else if (projectId) {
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

  function renderRow(row: HistoryRow) {
    const key = rowKey(row);
    const expanded = open === key;
    const agent = agentOptions.find((a) => a.id === row.agent);
    const accountText = sessionAccountLabel(row, accounts.accounts) ?? 'Account not recorded';
    const target = resumeTarget(row);
    const others = continueAccounts(row, accounts.accounts);
    return (
      <li key={key} className={`ah-row${expanded ? ' is-open' : ''}`}>
        <div className="ah-row-main">
          <button type="button" className="ah-row-toggle" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : key)}>
            <HistoryBrand command={agent?.command ?? row.agent} name={agent?.label ?? row.agent} />
            <span className="ah-row-text">
              <span className="ah-row-title">{rowTitle(row)}</span>
              <span className="ah-row-meta">
                {[folderName(row.cwd), row.branch, row.model, accountText, row.messageCount > 0 ? `${row.messageCount} msgs` : null].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="ah-row-time" title={new Date(row.updatedMs).toLocaleString()}>{timeAgo(row.updatedMs)}</span>
          </button>
          <button
            type="button"
            className="ah-btn ah-btn-sm"
            aria-expanded={expanded}
            onClick={() => setOpen(expanded ? null : key)}
            title={expanded ? 'Hide details' : 'Show details'}
          >
            <svg
              className={`ah-chevron${expanded ? ' open' : ''}`}
              width="8"
              height="8"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="9 6 15 12 9 18" />
            </svg>
            <span>{expanded ? 'Hide details' : 'Show details'}</span>
          </button>
        </div>
        {expanded && (
          <div className="ah-detail">
            <dl>
              <dt>Folder</dt><dd title={row.cwd ?? ''}>{row.cwd ?? 'Unknown'}</dd>
              {row.branch && (<><dt>Branch</dt><dd>{row.branch}</dd></>)}
              {row.model && (<><dt>Model</dt><dd>{row.model}</dd></>)}
              {accountText && (<><dt>Account</dt><dd title={row.account ?? accountText}>{accountText}</dd></>)}
              <dt>Messages</dt><dd>{row.messageCount > 0 ? row.messageCount : 'unknown'}</dd>
              <dt>Created</dt><dd>{new Date(row.createdMs).toLocaleString()}</dd>
            </dl>
            {row.firstPrompt && (
              <div className="ah-prompt">
                <span className="ah-prompt-label">First prompt</span>
                <p>{row.firstPrompt}</p>
              </div>
            )}
            {target.issue && <div className="ah-outside" role="note">{target.issue}</div>}
            <div className="ah-detail-actions">
              <button
                type="button"
                className="ah-btn"
                disabled={busy !== null || Boolean(target.issue)}
                onClick={() => void resume(row)}
              >
                Resume in chat
              </button>
              <button type="button" className="ah-btn" disabled={!resumable(row)} onClick={() => setHandoffRow(row)}>Hand off to another agent</button>
            </div>
            {others.length > 0 && target.projectId && target.provider && target.transcriptAgent && agent?.installed && (
              <div className="ah-detail-actions">
                {others.map((account) => (
                  <button
                    key={account.id}
                    type="button"
                    className="ah-btn"
                    disabled={busy !== null}
                    onClick={() => void resume(row, account)}
                    title="Copy the conversation to this account and open it in chat"
                  >
                    Continue in {account.id === 'default' ? `default account (${account.label})` : account.label}
                  </button>
                ))}
              </div>
            )}
            <div className="ah-detail-actions">
              <button type="button" className="ah-btn" onClick={() => copy(row.id, 'session ID')}>Copy session ID</button>
              {accountText && <button type="button" className="ah-btn" onClick={() => copy(accountText, 'account')}>Copy account</button>}
              {row.logPath && <button type="button" className="ah-btn" onClick={() => copy(row.logPath!, 'log path')}>Copy log path</button>}
              {row.firstPrompt && <button type="button" className="ah-btn" onClick={() => copy(row.firstPrompt, 'first prompt')}>Copy first prompt</button>}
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
      <div className="ah-toolbar">
        <input
          className="ah-search"
          type="search"
          placeholder="Search sessions"
          aria-label="Search sessions"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" className="ah-icon-btn" onClick={() => { void refreshDetection(); void refresh(true); }} disabled={loading} title="Refresh session history" aria-label="Refresh session history">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={loading ? 'ah-spin' : ''}>
            <path d="M21 12a9 9 0 1 1-2.6-6.4" /><path d="M21 4v5h-5" />
          </svg>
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
              <div className="ah-menu-sep" />
              <button type="button" role="menuitem" className="ah-menu-item" onClick={() => setAllGroups(true)}>
                <span className="ah-menu-tick" />
                <span>Collapse all groups</span>
              </button>
              <button type="button" role="menuitem" className="ah-menu-item" onClick={() => setAllGroups(false)}>
                <span className="ah-menu-tick" />
                <span>Expand all groups</span>
              </button>
              <div className="ah-menu-sep" />
              <button type="button" role="menuitemcheckbox" aria-checked={prefs.hideEmpty} className="ah-menu-item" onClick={() => setPrefs({ hideEmpty: !prefs.hideEmpty })}>
                <span className="ah-menu-tick">{prefs.hideEmpty && <Check />}</span>
                <span>Hide empty sessions</span>
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="ah-filters">
        <div className="ah-seg" role="group" aria-label="Scope">
          <button type="button" className={scope === 'project' ? 'on' : ''} onClick={() => setPrefs({ scope: 'project' })} disabled={!project}>Project</button>
          <button type="button" className={scope === 'all' ? 'on' : ''} onClick={() => setPrefs({ scope: 'all', group: 'project' })}>All</button>
        </div>
        <span className="ah-count" title="Filtered sessions out of all loaded sessions. Scope, agents, search, and Hide empty sessions affect this count.">{rows ? `${shown.length} of ${total} sessions` : ''}</span>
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
            {!isCollapsed(group.key) && <ul className="ah-rows">{group.rows.map(renderRow)}</ul>}
          </section>
        ))}
      </div>
      {handoffRow && <HandoffHistoryModal row={handoffRow} onClose={() => setHandoffRow(null)} />}
    </div>
  );
}
