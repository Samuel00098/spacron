import { useEffect, useMemo, useRef, useState } from 'react';
import Dropdown, { type DropdownOption } from '$lib/components/shared/Dropdown';
import { useStore } from '$lib/react/useStore';
import { listChatTrees, useChatWorkspace, type ChatTree } from './chatWorkspace';
import { branchInfo, refreshBranches } from '$lib/stores/gitBranch';
import { refreshProjectWorktrees, worktreesByProject } from '$lib/stores/projectWorktrees';

const baseIcon = (shape: React.ReactNode) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shape}</svg>
);
const LOCAL_ICON = baseIcon(<><rect x="4" y="5" width="16" height="11" rx="2" /><path d="M2 20h20" /></>);
const REMOTE_ICON = baseIcon(<path d="M17.5 19a4.5 4.5 0 0 0 .4-9A6.5 6.5 0 0 0 5.4 11.6 3.8 3.8 0 0 0 6 19Z" />);

/**
 * The strip under the composer of an empty project thread: where the work will
 * happen. "Current checkout" opens the workspace menu (create a new worktree),
 * and the branch picker lists every worktree of the project to start in. It is only
 * drawn before the first message; after that the thread is bound to its tree.
 */
export default function NewThreadWorkspaceBar({ selectedPath, onSelectPath, project, accessControl, newWorktree, onNewWorktreeChange, newWorktreeBase, onNewWorktreeBaseChange, preparing }: {
  /** Folder the thread will start in; null or the project root means the main checkout. */
  selectedPath: string | null;
  /** Pick an existing worktree (null = the main checkout). */
  onSelectPath: (path: string | null, branch?: string | null) => void;
  project: { id: string; name: string; root_path: string };
  accessControl?: React.ReactNode;
  /** Draft mode: the worktree is made on the first send, not on click. */
  newWorktree: boolean;
  onNewWorktreeChange: (value: boolean) => void;
  /** Remote branch the new worktree starts from; null means the local branch. */
  newWorktreeBase: string | null;
  onNewWorktreeBaseChange: (value: string | null) => void;
  preparing: boolean;
}) {
  const lists = useStore(worktreesByProject);
  const rows = lists[project.id];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [chatTrees, setChatTrees] = useState<ChatTree[]>([]);
  const branchRef = useRef<HTMLDivElement>(null);

  // Read again on every open, so a worktree made since then is listed.
  useEffect(() => {
    let stale = false;
    void refreshProjectWorktrees(project.id, project.root_path);
    void listChatTrees(project.id).then((trees) => { if (!stale) setChatTrees(trees); });
    return () => { stale = true; };
  }, [project.id, project.root_path, open]);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      if (!branchRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const worktrees = useMemo(() => [...(rows ?? []).filter((row) => !row.missing), ...chatTrees], [rows, chatTrees]);
  const main = worktrees.find((row) => row.is_main);
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const cwd = selectedPath || project.root_path;
  const { inWorktree, branch } = useChatWorkspace(project.id, project.root_path, cwd);
  const listed = worktrees.find((row) => norm(row.path) === norm(cwd));
  // The chat's own worktree, until the list that holds it has loaded.
  const own = !listed && inWorktree
    ? { path: cwd, branch, name: cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd, is_main: false }
    : null;
  const selected = own ?? listed ?? main;
  const label = selected?.branch || selected?.name || 'main';
  const shown = [...(own ? [own] : []), ...worktrees].filter((row) => `${row.branch ?? ''} ${row.name}`.toLowerCase().includes(query.trim().toLowerCase()));

  // The remote copy of the branch the project is on, if it has one.
  const branches = useStore(branchInfo);
  const remoteRef = [branches?.upstream, branches?.current && `origin/${branches.current}`]
    .find((ref) => ref && branches?.remote.includes(ref)) || null;
  useEffect(() => { if (newWorktree) void refreshBranches(project.id); }, [newWorktree, project.id]);
  useEffect(() => {
    if (newWorktreeBase && newWorktreeBase !== remoteRef) onNewWorktreeBaseChange(null);
  }, [newWorktreeBase, remoteRef, onNewWorktreeBaseChange]);
  const localName = main?.branch || main?.name || 'main';

  const choose = (path: string | null, branch: string | null) => {
    onSelectPath(path, branch);
    setOpen(false);
    setQuery('');
  };

  const workspaceOptions: DropdownOption[] = [
    { value: 'current', label: 'Current checkout' },
    { value: 'new', label: 'New worktree' },
  ];

  return (
    <div className="new-thread-bar">
      <Dropdown
        value={newWorktree ? 'new' : 'current'}
        options={workspaceOptions}
        disabled={preparing}
        onChange={(value) => onNewWorktreeChange(value === 'new')}
        ariaLabel="Workspace"
        boundarySelector=".chat-mode-panel"
        disableTooltips
      />
      <span className="new-thread-spacer" />
      {newWorktree && remoteRef && !preparing ? (
        <Dropdown
          value={newWorktreeBase ? 'remote' : 'local'}
          options={[
            { value: 'local', label: `From local ${localName}`, sublabel: 'Uses the commits on this computer', icon: LOCAL_ICON },
            { value: 'remote', label: `From remote ${remoteRef}`, sublabel: 'Downloads the latest version when you send', icon: REMOTE_ICON },
          ]}
          onChange={(value) => onNewWorktreeBaseChange(value === 'remote' ? remoteRef : null)}
          ariaLabel="Start the new worktree from"
          menuClassName="worktree-base-menu"
          boundarySelector=".chat-mode-panel"
          disableTooltips
        />
      ) : newWorktree ? (
        <span className="new-thread-branch-btn static" title="The new worktree is created from the checked-out branch when you send">
          <span aria-hidden="true">⑂</span> {preparing ? 'Creating worktree…' : `On send · from ${localName}`}
        </span>
      ) : (
      <div className="new-thread-branch" ref={branchRef}>
          <button type="button" disabled={preparing} className="new-thread-branch-btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)} title="Choose the worktree to work in">
            <span aria-hidden="true">⑂</span> {label}
          </button>
          {open && (
            <div className="new-thread-branch-menu" role="listbox">
              <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search worktrees..." aria-label="Search worktrees" />
              <div className="new-thread-branch-list">
                {shown.map((row) => (
                  <button key={row.path} type="button" role="option" aria-selected={row === selected} className={row === selected ? 'active' : ''} onClick={() => choose(row.is_main ? null : row.path, row.branch)}>
                    <span title={row.path}>{row.branch || row.name}</span>
                    <small>{row === selected ? 'current' : row.is_main ? 'main checkout' : 'worktree'}</small>
                  </button>
                ))}
                {shown.length === 0 && <div className="new-thread-branch-empty">No worktrees found</div>}
              </div>
            </div>
          )}
        </div>
      )}
      {accessControl}
    </div>
  );
}
