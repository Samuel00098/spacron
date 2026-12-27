import { useCallback, useEffect, useMemo, useState } from 'react';
import { activeProject } from '$lib/stores/workspace';
import { showToast } from '$lib/stores/notification';
import { copyTextToClipboard } from '$lib/utils/clipboard';
import {
  activeSessionId,
  createTerminalSession,
  devActiveSessionId,
  devPaneAssignments,
  devSessions,
  isAgentSession,
  paneAssignments,
  sessionHasRunningProcess,
  sessions,
  writeToSession,
} from '$lib/stores/terminal';
import { terminalRoomOpen } from '$lib/stores/layout';
import { get } from '$lib/stores/storeCompat';
import {
  addSnippet,
  deleteSnippet,
  loadGlobalSnippets,
  loadProjectSnippets,
  snippets,
  updateSnippet,
  type ShellSnippet,
} from '$lib/stores/snippets';
import { useStore } from '$lib/react/useStore';
import { layoutSnapshot } from '$lib/stores/layoutControl';
import './TerminalSnippetsPanel.css';

type Scope = 'global' | 'project';

/**
 * The scope the panel last showed, remembered across mounts.
 *
 * A project snippet is invisible from the Global tab, and this panel unmounts
 * whenever the left drawer switches tools — so a scope kept only in component
 * state reset to `global` every time it came back, and a snippet saved under
 * Project looked like it had never been saved at all. It is a preference, not
 * workspace state, so it lives in localStorage next to the global snippets
 * rather than in the per-project layout.
 */
const SCOPE_KEY = 'spacron_snippets_scope';

function readStoredScope(): Scope {
  try {
    return localStorage.getItem(SCOPE_KEY) === 'project' ? 'project' : 'global';
  } catch {
    return 'global';
  }
}

function writeStoredScope(scope: Scope) {
  try {
    localStorage.setItem(SCOPE_KEY, scope);
  } catch {
    // Losing the preference is not worth failing the click over.
  }
}

/** A snippet belongs to exactly one scope: the open project's, or global. */
function inScope(snippet: ShellSnippet, scope: Scope, project: { id: string } | null): boolean {
  if (scope === 'project') return Boolean(project) && snippet.projectId === project!.id;
  return snippet.projectId === undefined;
}

function matchesQuery(snippet: ShellSnippet, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  return (
    snippet.name.toLowerCase().includes(query) ||
    snippet.command.toLowerCase().includes(query) ||
    snippet.description.toLowerCase().includes(query)
  );
}

function PlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
      <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
    </svg>
  );
}

function DeleteIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2" />
    </svg>
  );
}

function RunIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: 4 }}>
      <polygon points="5 3 19 12 5 21 5 3" />
    </svg>
  );
}

export default function TerminalSnippetsPanel() {
  const project = useStore(activeProject);
  const isDev = useStore(layoutSnapshot).ambient === 'development';
  const sessionId = useStore(isDev ? devActiveSessionId : activeSessionId);
  const allSnippets = useStore(snippets);
  const [searchQuery, setSearchQuery] = useState('');
  const [currentScope, setCurrentScope] = useState<Scope>(readStoredScope);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formCommand, setFormCommand] = useState('');
  const [formDescription, setFormDescription] = useState('');

  useEffect(() => {
    loadGlobalSnippets();
  }, []);

  useEffect(() => {
    if (project) {
      void loadProjectSnippets(project);
    }
  }, [project]);

  // Falling back with no project open is not a choice the user made, so it is
  // deliberately not written to `SCOPE_KEY` — reopening the project must land
  // back on Project rather than on whatever this fallback picked.
  useEffect(() => {
    if (currentScope === 'project' && !project) {
      setCurrentScope('global');
    }
  }, [currentScope, project]);

  const chooseScope = useCallback((scope: Scope) => {
    setCurrentScope(scope);
    writeStoredScope(scope);
  }, []);

  const scopeCounts = useMemo(
    () => ({
      global: allSnippets.filter((snippet) => snippet.projectId === undefined).length,
      project: project
        ? allSnippets.filter((snippet) => snippet.projectId === project.id).length
        : 0,
    }),
    [allSnippets, project],
  );

  const filteredSnippets = useMemo(
    () => allSnippets.filter((snippet) => inScope(snippet, currentScope, project) && matchesQuery(snippet, searchQuery)),
    [allSnippets, currentScope, project, searchQuery],
  );

  // How many snippets the tab you are *not* looking at would show for the same
  // search. A snippet only ever appears under its own scope, so without this an
  // empty list is indistinguishable from a snippet that was never saved.
  const otherScope: Scope = currentScope === 'global' ? 'project' : 'global';
  const otherScopeMatches = useMemo(
    () => allSnippets.filter((snippet) => inScope(snippet, otherScope, project) && matchesQuery(snippet, searchQuery)).length,
    [allSnippets, otherScope, project, searchQuery],
  );

  function resetForm() {
    setFormName('');
    setFormCommand('');
    setFormDescription('');
    setEditingId(null);
    setShowForm(false);
  }

  function handleSave() {
    const name = formName.trim();
    const command = formCommand.trim();
    const description = formDescription.trim();

    if (!name || !command) {
      showToast('Name and Command are required', 'warning');
      return;
    }

    const projectId = currentScope === 'project' && project ? project.id : undefined;
    if (editingId) {
      updateSnippet(editingId, name, command, description);
      showToast('Snippet updated', 'success');
    } else {
      addSnippet(name, command, description, projectId);
      showToast('Snippet created', 'success');
    }

    resetForm();
  }

  function handleEdit(snippet: ShellSnippet) {
    setFormName(snippet.name);
    setFormCommand(snippet.command);
    setFormDescription(snippet.description);
    setEditingId(snippet.id);
    chooseScope(snippet.projectId ? 'project' : 'global');
    setShowForm(true);
  }

  function handleDelete(id: string) {
    if (confirm('Are you sure you want to delete this snippet?')) {
      deleteSnippet(id);
      showToast('Snippet deleted', 'info');
    }
  }

  // Snippets are shell commands: run them in a plain shell (the Terminal
  // room), never in an agent's terminal, where they would be typed into the
  // agent's prompt, nor in a shell still running a command. The focused idle
  // shell wins, then an idle one in the Terminal grid, then any other idle
  // plain shell; with none, a new shell is opened for it.
  async function runSnippet(command: string) {
    const list = get(isDev ? devSessions : sessions);
    const isShell = (id: number | null | undefined) => {
      const session = id == null ? null : list.find((s) => s.id === id);
      // Idle only: a shell busy with a command (a dev server, a build) keeps it.
      return session != null && !isAgentSession(session) && !session.hidden && session.isRunning
        && !session.isExecuting && !sessionHasRunningProcess(session);
    };
    const grid = get(isDev ? devPaneAssignments : paneAssignments);
    let target: number | null = isShell(sessionId) ? sessionId
      : grid.find((id) => isShell(id)) ?? list.find((s) => isShell(s.id))?.id ?? null;
    if (target === null) {
      target = await createTerminalSession(undefined, undefined, undefined, { isDev });
      if (target === null) {
        showToast('Could not open a terminal for this command', 'warning');
        return;
      }
    }
    if (!isDev) terminalRoomOpen.set(true);
    writeToSession(target, `${command}\r`);
    showToast('Command sent to terminal', 'success');
  }

  function copyToClipboard(text: string) {
    void copyTextToClipboard(text).then(() => {
      showToast('Command copied to clipboard', 'info');
    });
  }

  function toggleForm() {
    setShowForm((value) => {
      const next = !value;
      if (next) setEditingId(null);
      return next;
    });
  }

  return (
    <div className="snippets-panel">
      <div className="panel-header">
        <h3 className="panel-title">Shell Snippets</h3>
        <button className="add-btn" onClick={toggleForm} title={showForm ? 'Cancel' : 'Add Snippet'}>
          {showForm ? <XIcon /> : <PlusIcon />}
        </button>
      </div>

      {showForm && (
        <div className="creator-form">
          <div className="form-title">{editingId ? 'Edit Snippet' : 'Create Snippet'}</div>

          <div className="input-wrap">
            <label htmlFor="sn-name" className="field-label">Name</label>
            <input id="sn-name" type="text" className="input-box" value={formName} onChange={(event) => setFormName(event.target.value)} placeholder="e.g. Run Build" />
          </div>

          <div className="input-wrap">
            <label htmlFor="sn-desc" className="field-label">Description</label>
            <input id="sn-desc" type="text" className="input-box" value={formDescription} onChange={(event) => setFormDescription(event.target.value)} placeholder="What this command does..." />
          </div>

          <div className="input-wrap">
            <label htmlFor="sn-command" className="field-label">Command</label>
            <textarea id="sn-command" className="input-box command-area" value={formCommand} onChange={(event) => setFormCommand(event.target.value)} placeholder="e.g. npm run build" />
          </div>

          {project && (
            <div className="input-wrap scope-wrap">
              <span className="field-label">Scope</span>
              <div className="scope-toggle-group">
                <button type="button" className={`toggle-opt${currentScope === 'global' ? ' active' : ''}`} onClick={() => chooseScope('global')}>
                  Global
                </button>
                <button type="button" className={`toggle-opt${currentScope === 'project' ? ' active' : ''}`} onClick={() => chooseScope('project')}>
                  Project
                </button>
              </div>
            </div>
          )}

          <div className="form-actions">
            <button type="button" className="btn-cancel" onClick={resetForm}>Cancel</button>
            <button type="button" className="btn-save" onClick={handleSave}>Save</button>
          </div>
        </div>
      )}

      {project && !showForm && (
        <div className="scope-tabs">
          <button className={`scope-tab${currentScope === 'global' ? ' active' : ''}`} onClick={() => chooseScope('global')}>
            Global
            {scopeCounts.global > 0 && <span className="scope-count">{scopeCounts.global}</span>}
          </button>
          <button className={`scope-tab${currentScope === 'project' ? ' active' : ''}`} onClick={() => chooseScope('project')}>
            Project ({project.name})
            {scopeCounts.project > 0 && <span className="scope-count">{scopeCounts.project}</span>}
          </button>
        </div>
      )}

      {!showForm && (
        <div className="search-bar">
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7">
            <circle cx="8" cy="8" r="5.5" /><path d="m12 12 5 5" />
          </svg>
          <input type="text" aria-label="Search snippets" className="search-input" placeholder="Search snippets..." value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />
        </div>
      )}

      <div className="snippet-list scrollable">
        {filteredSnippets.length === 0 ? (
          <div className="snippet-empty">
            <svg className="empty-icon" aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="4" width="20" height="16" rx="3" />
              <path d="m6 9 3 3-3 3m6 0h5" />
            </svg>
            <strong>{searchQuery.trim() ? 'No matching snippets' : `No ${currentScope} snippets yet`}</strong>
            {!searchQuery.trim() && (
              <span>{currentScope === 'project' ? 'Save commands for this project.' : 'Save commands to reuse across projects.'}</span>
            )}
            <div className="empty-actions">
              {!showForm && (searchQuery.trim() ? (
                <button className="action-btn copy-btn" onClick={() => setSearchQuery('')}>Clear search</button>
              ) : (
                <button className="action-btn run-btn" onClick={() => setShowForm(true)}><PlusIcon />New snippet</button>
              ))}
              {otherScopeMatches > 0 && (
                <button className="action-btn copy-btn" onClick={() => chooseScope(otherScope)}>
                  View {otherScopeMatches} in {otherScope === 'project' ? 'this project' : 'Global'}
                </button>
              )}
            </div>
          </div>
        ) : (
          filteredSnippets.map((snippet) => (
            <div className="snippet-card" key={snippet.id}>
              <div className="card-top">
                <div className="card-info">
                  <div className="snippet-name">{snippet.name}</div>
                  {snippet.description && <div className="snippet-desc">{snippet.description}</div>}
                </div>
                <div className="card-actions">
                  <button className="icon-btn edit-btn" onClick={() => handleEdit(snippet)} title="Edit">
                    <EditIcon />
                  </button>
                  <button className="icon-btn delete-btn" onClick={() => handleDelete(snippet.id)} title="Delete">
                    <DeleteIcon />
                  </button>
                </div>
              </div>
              <div className="card-body">
                <code className="command-box">{snippet.command}</code>
              </div>
              <div className="card-footer">
                <button className="action-btn copy-btn" onClick={() => copyToClipboard(snippet.command)} title="Copy Command">
                  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                    <rect x="5" y="5" width="9" height="9" rx="2" /><path d="M3 11H2V3a1 1 0 0 1 1-1h8v1" />
                  </svg>
                  Copy
                </button>
                <button className="action-btn run-btn" onClick={() => void runSnippet(snippet.command)} title="Run in a terminal (never an agent's)">
                  <RunIcon />
                  Run
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
