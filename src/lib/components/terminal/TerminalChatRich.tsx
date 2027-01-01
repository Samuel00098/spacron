/**
 * The richer parts of the terminal chat view, after Orca's native chat:
 * diff cards and each turn's changed files, the docked to-do list, subagent
 * runs, opened pull requests with CI, link previews, the find bar, the message
 * rail, jump-to-latest, queued follow-ups, the `/` and `@` menus, the
 * usage-limit row and message actions. `TerminalChatView` composes them.
 */

import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import { copyTextToClipboard } from '$lib/utils/clipboard';
import { useStore } from '$lib/react/useStore';
import { readAloudMessageId, readAloudSupported, readAloudSuppressed, toggleReadAloud } from '$lib/services/read-aloud';
import { readAloudSettings } from '$lib/stores/readAloud';
import { highlightLines, languageForPath } from '$lib/services/chat-highlight';
import {
  formatClock,
  formatMessageTimestamp,
  parsePullRequestUrl,
  withContext,
  type DiffLine,
  type FileChange,
  type FileRollup,
  type SlashCommand,
  type SubagentCall,
  type TodoItem,
  type UsageLimit,
} from '$lib/services/terminal-chat-rich';
import type { TerminalChatItem, TranscriptResult } from '$lib/services/terminal-chat';
import type { QueuedMessage } from '$lib/services/terminal-chat-queue';
import { chatDiffReview } from '$lib/stores/chatDiffReview';
import './TerminalChatRich.css';

/** Optional override for opening http(s) links (e.g. Standalone Chat or Bot Browser). */
export const ChatLinkOpenerContext = createContext<((url: string) => void) | null>(null);

function useOpenExternalUrl(): (url: string) => void {
  const custom = useContext(ChatLinkOpenerContext);
  return custom ?? ((url: string) => { void openUrlInPreviewPanel(url); });
}

function baseName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;
}

function dirName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  parts.pop();
  return parts.join('/');
}

function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="tcr-counts">
      {added > 0 && <span className="add">+{added}</span>}
      {removed > 0 && <span className="del">−{removed}</span>}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Diffs
// ---------------------------------------------------------------------------

const DIFF_PREVIEW_ROWS = 80;

/** One file's change as a unified diff, highlighted in the file's language. */
export function DiffCard({ change, onOpen, defaultOpen = true, bare = false }: { change: FileChange; onOpen?: (path: string) => void; defaultOpen?: boolean; bare?: boolean }) {
  const [openState, setOpen] = useState(defaultOpen);
  // Bare: just the diff, under a tool line that already names the file.
  const open = bare || openState;
  const [all, setAll] = useState(false);
  const rows = useMemo(() => withContext(change.lines), [change.lines]);
  const shown = useMemo(() => (all ? rows : rows.slice(0, DIFF_PREVIEW_ROWS)), [rows, all]);
  const lang = languageForPath(change.path);
  const [html, setHtml] = useState<Map<DiffLine, string> | null>(null);

  useEffect(() => {
    if (!open || !lang) return;
    let cancelled = false;
    const lines = shown.filter((r): r is DiffLine => r != null);
    // Each side highlighted as one text, so strings and comments that span lines colour right.
    const side = (keep: (l: DiffLine) => boolean) => lines.filter(keep);
    const before = side((l) => l.type !== 'add');
    const after = side((l) => l.type !== 'del');
    void Promise.all([
      highlightLines(before.map((l) => l.text).join('\n'), lang),
      highlightLines(after.map((l) => l.text).join('\n'), lang),
    ]).then(([b, a]) => {
      if (cancelled || !b || !a) return;
      const map = new Map<DiffLine, string>();
      before.forEach((l, i) => map.set(l, b[i] ?? ''));
      after.forEach((l, i) => { if (!map.has(l)) map.set(l, a[i] ?? ''); });
      setHtml(map);
    });
    return () => { cancelled = true; };
  }, [open, lang, shown]);

  const label = change.kind === 'write' ? 'Created' : change.kind === 'delete' ? 'Deleted' : 'Edited';
  return (
    <div className={`tcr-diff${open ? ' open' : ''}${bare ? ' bare' : ''}`}>
      {!bare && <div className="tcr-diff-head" data-file-path={change.kind === 'delete' ? undefined : change.path}>
        <button type="button" className="tcr-diff-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <svg className="tcr-chevron" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 2 6.5 5l-3 3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span className="tcr-diff-kind">{label}</span>
          <span className="tcr-diff-name">{baseName(change.path)}</span>
          {dirName(change.path) && <span className="tcr-diff-dir"><bdi>{dirName(change.path)}</bdi></span>}
          <Counts added={change.added} removed={change.removed} />
        </button>
        {onOpen && change.kind !== 'delete' && (
          <button type="button" className="tcr-link-btn" onClick={() => onOpen(change.path)}>Open</button>
        )}
      </div>}
      {open && (
        <div className="tcr-diff-body" role="table" aria-label={`Changes to ${change.path}`}>
          {shown.map((row, index) => (row == null
            ? <div key={`gap-${index}`} className="tcr-diff-gap">⋯</div>
            : (
              <div key={index} className={`tcr-diff-row ${row.type}`}>
                <span className="tcr-diff-sign" aria-hidden="true">{row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' '}</span>
                {html?.has(row)
                  ? <code dangerouslySetInnerHTML={{ __html: html.get(row) || ' ' }} />
                  : <code>{row.text || ' '}</code>}
              </div>
            )))}
          {!all && rows.length > DIFF_PREVIEW_ROWS && (
            <button type="button" className="tcr-diff-more" onClick={() => setAll(true)}>Show {rows.length - DIFF_PREVIEW_ROWS} more lines</button>
          )}
        </div>
      )}
    </div>
  );
}

const DOCUMENT_FILE = /(^|[\\/])[^.\\/]+$|\.(md|mdx|markdown|txt|rst|pdf|docx?|rtf|csv|xlsx?|pptx?|log)$/i;

function FileKindIcon({ path, folder = false }: { path: string; folder?: boolean }) {
  return (
    <svg className="tcr-turn-file-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {folder ? <path d="M3 6a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" /> : DOCUMENT_FILE.test(path)
        ? <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>
        : <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />}
    </svg>
  );
}

/** Dash length for a line count: longer for more lines, levelling off. */
function markWidth(lines: number): number {
  return Math.min(16, Math.round(3 + 2.2 * Math.log2(lines)));
}

/** How much a file changed, as a green and a red dash. */
function ChangeMarks({ file }: { file: FileRollup }) {
  const label = `${file.added} added, ${file.removed} removed`;
  return (
    <span className="tcr-turn-marks" role="img" aria-label={label} title={label}>
      {file.added > 0 && <span className="add" style={{ width: markWidth(file.added) }} />}
      {file.removed > 0 && <span className="del" style={{ width: markWidth(file.removed) }} />}
    </span>
  );
}

/** The files one agent turn changed, under its last reply. */
export function TurnChanges({ files, unclear = [], truncated = false, past = false, changesFor, onOpen, standalone = false, repoPath = null, branch = null }: {
  files: FileRollup[];
  /** Changed during the turn, but it is not known by whom. */
  unclear?: FileRollup[];
  /** More files changed than were compared. */
  truncated?: boolean;
  /** The files by command were worked out from the chat, without their lines. */
  past?: boolean;
  changesFor: (path: string) => FileChange[];
  onOpen: (path: string) => void;
  standalone?: boolean;
  repoPath?: string | null;
  branch?: string | null;
}) {
  const listId = useId();
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [showAllUnclear, setShowAllUnclear] = useState(false);
  const [expandedFiles, setExpandedFiles] = useState<ReadonlySet<string>>(() => new Set());
  function openReview(path: string) {
    chatDiffReview.set({
      kind: 'turn',
      standalone,
      repoPath: repoPath ?? null,
      branch: branch ?? null,
      initialPath: path,
      files: [...files, ...unclear].filter((file) => !file.count).map(({ path, added, removed }) => ({
        path, added, removed, patches: changesFor(path).filter((change) => change.lines.length > 0),
        ...(unclear.some((file) => file.path === path) ? { unclear: true } : {}),
      })),
      onOpenFile: onOpen,
    });
  }
  function toggleFile(path: string) {
    setExpandedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }
  // Files nobody can be credited with stay out of the "Edited" totals.
  const counted = files.length ? files : unclear;
  const added = counted.reduce((n, f) => n + f.added, 0);
  const removed = counted.reduce((n, f) => n + f.removed, 0);
  const folders = counted.filter((file) => file.count).length;
  const some = (n: number, name: string) => (n === 1 ? `1 ${name}` : `${n} ${name}s`);
  const count = [some(counted.length - folders, 'file'), some(folders, 'folder')].filter((text) => !text.startsWith('0 ')).join(' and ');
  const reviewable = counted.find((file) => !file.count);
  const previewCount = 3;
  // Two files with one name (index.ts) also show their folder.
  const names = [...files, ...unclear].map((file) => baseName(file.path));
  const sharedNames = new Set(names.filter((name, index) => names.indexOf(name) !== index));
  const row = (file: FileRollup) => {
    const expanded = expandedFiles.has(file.path);
    const patches = expanded ? changesFor(file.path).filter((change) => change.lines.length > 0) : [];
    return (
      <div key={file.path} className={`tcr-turn-file-item${expanded ? ' open' : ''}`} data-file-path={file.deleted || file.count ? undefined : file.path}>
        <button type="button" className="tcr-turn-file-row" title={`${file.path}${file.created ? ' (new)' : file.deleted ? ' (deleted)' : ''}${file.byCommand ? ', changed by a terminal command' : ''}`} aria-expanded={expanded} onClick={() => toggleFile(file.path)}>
          <FileKindIcon path={file.path} folder={Boolean(file.count)} />
          <span className={`tcr-turn-file-name${file.deleted ? ' gone' : ''}`}>{baseName(file.path)}</span>
          {sharedNames.has(baseName(file.path)) && <span className="tcr-turn-file-dir">{baseName(dirName(file.path))}</span>}
          {file.byCommand && <span className="tcr-turn-file-how">by command</span>}
          {file.count ? <span className="tcr-turn-file-how">{some(file.count, 'file')}</span> : <ChangeMarks file={file} />}
        </button>
        {expanded && (
          <div className="tcr-turn-file-diff">
            {patches.length > 0
              ? patches.map((change, index) => <DiffCard key={`${file.path}-${index}`} change={change} bare />)
              : <div className="tcr-turn-file-empty">{file.count ? 'Git ignores this folder, so only the number of changed files is known.' : 'No diff preview available for this file.'}</div>}
            {!file.count && <div className="tcr-turn-file-diff-actions">
              {!file.deleted && <button type="button" className="tcr-link-btn" onClick={() => onOpen(file.path)}>Open file</button>}
              <button type="button" className="tcr-link-btn" onClick={() => openReview(file.path)}>Open in diff view</button>
            </div>}
          </div>
        )}
      </div>
    );
  };
  return (
    <div className="tcr-turn-changes">
      <div className="tcr-turn-changes-head">
        <button type="button" className="tcr-turn-change-toggle" aria-expanded={!collapsed} aria-controls={listId}
          onClick={() => setCollapsed(!collapsed)}>
          <span className="tcr-turn-title">{files.length ? `Edited ${count}` : `${count} changed, not sure who`}</span>
          <Counts added={added} removed={removed} />
        </button>
        {reviewable && <button type="button" className="tcr-link-btn tcr-turn-review" onClick={() => openReview(reviewable.path)}>View changes</button>}
      </div>
      <div id={listId} hidden={collapsed} className="tcr-turn-file-list">
        {(showAll ? files : files.slice(0, previewCount)).map(row)}
        {files.length > previewCount && (
          <button type="button" className="tcr-link-btn tcr-turn-more" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show less' : `Show ${files.length - previewCount} more`}
          </button>
        )}
        {unclear.length > 0 && (
          <div className="tcr-turn-unclear" role="group" aria-label="Not sure who changed these">
            <p className="tcr-turn-note">
              {files.length > 0 && <strong>{unclear.length === 1 ? '1 more file changed, not sure who. ' : `${unclear.length} more files changed, not sure who. `}</strong>}
              Changed while this agent was running something. It could be its command, another agent or you.
            </p>
            {(showAllUnclear ? unclear : unclear.slice(0, previewCount)).map(row)}
            {unclear.length > previewCount && (
              <button type="button" className="tcr-link-btn tcr-turn-more" onClick={() => setShowAllUnclear(!showAllUnclear)}>
                {showAllUnclear ? 'Show less' : `Show ${unclear.length - previewCount} more`}
              </button>
            )}
          </div>
        )}
        {past && <p className="tcr-turn-note">Files marked “by command” were worked out from the commands in this chat. Their line changes were not recorded, and some may be missing.</p>}
        {truncated && <p className="tcr-turn-note">There were too many files to check them all, so some may be missing.</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// To-do list
// ---------------------------------------------------------------------------

export function TodoDock({ todos, busy = false }: { todos: TodoItem[]; busy?: boolean }) {
  const done = todos.filter((t) => t.status === 'completed').length;
  const allDone = done === todos.length;
  const [open, setOpen] = useState(() => busy || !allDone);
  const prevAllDoneRef = useRef(allDone);
  useEffect(() => {
    const justFinished = !prevAllDoneRef.current && allDone && !busy;
    const becameActive = prevAllDoneRef.current && !allDone;
    prevAllDoneRef.current = allDone;
    if (justFinished) setOpen(false);
    else if (becameActive) setOpen(true);
  }, [allDone, busy]);
  const current = todos.find((t) => t.status === 'in_progress');
  return (
    <div className={`tcr-todos${open ? ' open' : ''}${allDone ? ' all-done' : ''}`}>
      <button type="button" className="tcr-todos-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" /></svg>
        <span className="tcr-todos-title">{allDone ? `All ${todos.length} tasks done` : `${done} of ${todos.length} done`}</span>
        {!open && current && <span className="tcr-todos-current">{current.text}</span>}
        <svg className="tcr-chevron" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 2 6.5 5l-3 3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <ul className="tcr-todos-list">
          {todos.map((todo, index) => (
            <li key={index} className={todo.status}>
              <span className="tcr-todo-box" aria-hidden="true">
                {todo.status === 'completed' && <svg width="9" height="9" viewBox="0 0 12 12"><path d="m2.5 6.2 2.3 2.3 4.7-5" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>}
                {todo.status === 'in_progress' && <span className="tcr-todo-dot" />}
              </span>
              <span>{todo.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Subagents
// ---------------------------------------------------------------------------

/**
 * A subagent run: what it was asked, and (Claude Code) its own transcript,
 * read from the file it writes beside the parent conversation.
 */
export function SubagentRow({
  item,
  call,
  cwd,
  parentSessionId,
  live,
  renderTranscript,
}: {
  item: TerminalChatItem;
  call: SubagentCall;
  cwd: string | null;
  parentSessionId: string | null;
  live: boolean;
  renderTranscript: (items: TerminalChatItem[]) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [transcript, setTranscript] = useState<TerminalChatItem[] | null>(null);
  const status = item.toolStatus ?? 'running';
  const canRead = Boolean(item.subagentId && cwd && parentSessionId);

  useEffect(() => {
    if (!open || !canRead) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try {
        const result = await invoke<TranscriptResult>('agent_subagent_transcript_read', {
          query: { cwd, sessionId: parentSessionId, agentId: item.subagentId },
        });
        if (!cancelled) setTranscript(result.messages);
      } catch {
        if (!cancelled) setTranscript([]);
      }
      // A running subagent keeps writing; follow it while open.
      if (!cancelled && (live || status === 'running')) timer = setTimeout(load, 2000);
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [open, canRead, cwd, parentSessionId, item.subagentId, live, status]);

  const steps = transcript?.filter((i) => i.kind === 'tool').length ?? 0;
  return (
    <div className={`tcr-subagent ${status}${open ? ' open' : ''}`}>
      <button type="button" className="tcr-subagent-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={`terminal-chat-status-dot ${status}`} aria-hidden="true" />
        <span className="tcr-subagent-kind">{call.type ? call.type : 'Subagent'}</span>
        <span className="tcr-subagent-desc">{call.description}</span>
        {transcript && steps > 0 && <span className="tcr-subagent-steps">{steps === 1 ? '1 step' : `${steps} steps`}</span>}
        <svg className="tcr-chevron" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 2 6.5 5l-3 3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="tcr-subagent-body">
          {call.prompt && (
            <details className="tcr-subagent-prompt">
              <summary>Instructions</summary>
              <pre>{call.prompt}</pre>
            </details>
          )}
          {canRead && transcript == null && <div className="tcr-muted">Loading the subagent's work…</div>}
          {transcript && transcript.length > 0 && <div className="tcr-subagent-transcript">{renderTranscript(transcript)}</div>}
          {(!canRead || (transcript && transcript.length === 0)) && item.toolOutput && (
            <div className="tcr-subagent-result">
              <div className="tcr-muted">Result</div>
              <pre>{item.toolOutput}</pre>
            </div>
          )}
          {status === 'running' && !transcript?.length && !item.toolOutput && <div className="tcr-muted">Working…</div>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pull requests
// ---------------------------------------------------------------------------

interface PullRequestStatus {
  number: number | null;
  title: string | null;
  state: string | null;
  draft: boolean;
  checksTotal: number;
  checksPassed: number;
  checksFailed: number;
  checksPending: number;
}

const prCache = new Map<string, { at: number; status: PullRequestStatus | null; error: string | null }>();

/** An opened pull request, with its state and CI checks from `gh`, refreshed while checks run. */
export function PullRequestCard({ url, ciLines = true }: { url: string; ciLines?: boolean }) {
  const ref = parsePullRequestUrl(url);
  const [state, setState] = useState(() => prCache.get(url) ?? null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      let next: { at: number; status: PullRequestStatus | null; error: string | null };
      try {
        next = { at: Date.now(), status: await invoke<PullRequestStatus>('chat_pr_status', { url }), error: null };
      } catch (err) {
        next = { at: Date.now(), status: null, error: err instanceof Error ? err.message : String(err) };
      }
      prCache.set(url, next);
      if (cancelled) return;
      setState(next);
      const pending = next.status && next.status.state === 'OPEN' && (next.status.checksPending > 0 || next.status.checksTotal === 0);
      if (pending) timer = setTimeout(load, 45_000);
    };
    const cached = prCache.get(url);
    if (!cached || Date.now() - cached.at > 30_000) void load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [url]);

  const status = state?.status ?? null;
  const prState = status?.draft ? 'DRAFT' : status?.state ?? null;
  let ci: { tone: string; text: string } | null = null;
  if (status && status.checksTotal > 0) {
    if (status.checksFailed) ci = { tone: 'error', text: `${status.checksFailed} of ${status.checksTotal} checks failed` };
    else if (status.checksPending) ci = { tone: 'running', text: `Checks running · ${status.checksPassed} of ${status.checksTotal} passed` };
    else ci = { tone: 'done', text: `All ${status.checksTotal} checks passed` };
  }
  const finished = ciLines && status && status.checksTotal > 0 && status.checksPending === 0;
  const openExternal = useOpenExternalUrl();
  return (
    <>
    <button type="button" className="tcr-pr" onClick={() => openExternal(url)} title={url}>
      <svg className="tcr-pr-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="2.2" /><circle cx="6" cy="18" r="2.2" /><circle cx="18" cy="18" r="2.2" /><path d="M6 8.2v7.6M18 15.8V9a3 3 0 0 0-3-3h-4m0 0 2.5-2.5M11 6l2.5 2.5" /></svg>
      <span className="tcr-pr-main">
        <span className="tcr-pr-title">{status?.title ?? (ref ? `${ref.owner}/${ref.repo} #${ref.number}` : url)}</span>
        <span className="tcr-pr-meta">
          {ref && <span>{ref.repo} #{ref.number}</span>}
          {prState && <span className={`tcr-pr-state ${prState.toLowerCase()}`}>{prState === 'OPEN' ? 'Open' : prState.charAt(0) + prState.slice(1).toLowerCase()}</span>}
          {ci && ciLines && <span className={`tcr-pr-ci ${ci.tone}`}><span className={`terminal-chat-status-dot ${ci.tone}`} />{ci.text}</span>}
          {state?.error && !status && <span className="tcr-muted">{state.error}</span>}
        </span>
      </span>
    </button>
    {finished && (
      <div className={`tcr-ci-line ${status.checksFailed ? 'error' : 'done'}`} role="status">
        <span className={`terminal-chat-status-dot ${status.checksFailed ? 'error' : 'done'}`} aria-hidden="true" />
        {status.checksFailed
          ? `CI failed on #${status.number ?? ref?.number ?? ''}: ${status.checksFailed} of ${status.checksTotal} checks failed`
          : `CI passed on #${status.number ?? ref?.number ?? ''}: all ${status.checksTotal} checks passed`}
      </div>
    )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Link previews
// ---------------------------------------------------------------------------

interface LinkPreview { url: string; title: string | null; description: string | null; siteName: string | null; image: string | null }

const previewCache = new Map<string, Promise<LinkPreview | null>>();

function loadPreview(url: string): Promise<LinkPreview | null> {
  let pending = previewCache.get(url);
  if (!pending) {
    pending = invoke<LinkPreview>('chat_link_preview', { url }).catch(() => null);
    previewCache.set(url, pending);
  }
  return pending;
}

/** Web links in a reply, up to three, a sentence or two about each. */
export function LinkPreviews({ urls }: { urls: string[] }) {
  return (
    <div className="tcr-links">
      {urls.slice(0, 3).map((url) => <LinkPreviewCard key={url} url={url} />)}
    </div>
  );
}

function githubLabel(url: string): { title: string; meta: string } | null {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\/(pull|issues|blob|tree|commit)\/([^?#]+))?/.exec(url);
  if (!m) return null;
  const [, owner, repo, kind, rest] = m;
  if (!kind) return { title: `${owner}/${repo}`, meta: 'GitHub repository' };
  if (kind === 'pull') return { title: `${owner}/${repo} #${rest.split('/')[0]}`, meta: 'Pull request' };
  if (kind === 'issues') return { title: `${owner}/${repo} #${rest.split('/')[0]}`, meta: 'Issue' };
  if (kind === 'commit') return { title: `${owner}/${repo}@${rest.slice(0, 7)}`, meta: 'Commit' };
  return { title: rest.split('/').slice(1).join('/') || repo, meta: `${owner}/${repo}` };
}

function LinkPreviewCard({ url }: { url: string }) {
  const openExternal = useOpenExternalUrl();
  const github = githubLabel(url);
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  useEffect(() => {
    if (github) return;
    let cancelled = false;
    void loadPreview(url).then((p) => { if (!cancelled) setPreview(p); });
    return () => { cancelled = true; };
  }, [url, github]);
  let host = url;
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* keep the url */ }
  if (!github && (!preview || (!preview.title && !preview.description))) return null;
  return (
    <button type="button" className="tcr-link-card" onClick={() => openExternal(url)} title={url}>
      {preview?.image && <img src={preview.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />}
      <span className="tcr-link-text">
        <span className="tcr-link-site">{github ? github.meta : preview?.siteName ?? host}</span>
        <span className="tcr-link-title">{github ? github.title : preview?.title ?? host}</span>
        {!github && preview?.description && <span className="tcr-link-desc">{preview.description}</span>}
      </span>
    </button>
  );
}

/** Web links in markdown text, in order, without images and duplicates. */
export function linksIn(text: string): string[] {
  const found: string[] = [];
  const re = /(!?)\[[^\]]*\]\((https?:\/\/[^\s)]+)\)|(?<![(\w])(https?:\/\/[^\s<>()[\]"'`]+[^\s<>()[\]"'`.,;:!?])/g;
  for (const m of text.matchAll(re)) {
    if (m[1] === '!') continue;
    const url = m[2] ?? m[3];
    if (url && !found.includes(url)) found.push(url);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Find bar
// ---------------------------------------------------------------------------

type HighlightRegistry = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
const highlights = (): HighlightRegistry | null =>
  typeof CSS !== 'undefined' && 'highlights' in CSS ? ((CSS as unknown as { highlights: HighlightRegistry }).highlights) : null;
const HighlightCtor = (): (new (...ranges: Range[]) => unknown) | null =>
  (typeof window !== 'undefined' && (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight) || null;

/** Search the conversation on screen; matches are highlighted and stepped through. */
export function FindBar({ root, onClose, revision, initialQuery = '' }: {
  root: HTMLElement | null;
  onClose: () => void;
  revision: unknown;
  /** Text to find at once, starting from the first message that has it. */
  initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const startInMessage = useRef(Boolean(initialQuery));
  const [ranges, setRanges] = useState<Range[]>([]);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select(); }, []);

  useEffect(() => {
    const needle = query.trim().toLowerCase();
    if (!root || needle.length < 1) {
      setRanges([]);
      return;
    }
    const found: Range[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement?.closest('.tcr-skip-find, button, script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let node = walker.nextNode(); node && found.length < 2000; node = walker.nextNode()) {
      // A line break inside a paragraph is drawn as a space.
      const text = node.textContent?.toLowerCase().replace(/\s/g, ' ') ?? '';
      for (let at = text.indexOf(needle); at >= 0 && found.length < 2000; at = text.indexOf(needle, at + needle.length)) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        found.push(range);
      }
    }
    setRanges(found);
    // The steps of a turn may hold the text too; the search matched a message.
    const first = startInMessage.current
      ? found.findIndex((range) => range.startContainer.parentElement?.closest('.terminal-chat-user-bubble, .terminal-chat-md'))
      : -1;
    if (first >= 0) startInMessage.current = false;
    setIndex((i) => (first >= 0 ? first : Math.min(i, Math.max(0, found.length - 1))));
  }, [query, root, revision]);

  useEffect(() => {
    const registry = highlights();
    const Ctor = HighlightCtor();
    if (!registry || !Ctor) return;
    registry.set('tc-find', new Ctor(...ranges));
    const current = ranges[index];
    if (current) registry.set('tc-find-current', new Ctor(current));
    else registry.delete('tc-find-current');
    return () => {
      registry.delete('tc-find');
      registry.delete('tc-find-current');
    };
  }, [ranges, index]);

  useEffect(() => {
    const current = ranges[index];
    const el = current?.startContainer.parentElement;
    if (!current || !el) return;
    // Reading a match is scrolling away: without this the chat follows its end.
    const show = () => {
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      el.scrollIntoView({ block: 'center' });
    };
    show();
    // Messages that have only just loaded send the chat to its end a frame later.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(show); });
    return () => cancelAnimationFrame(frame);
  }, [ranges, index]);

  const step = (delta: number) => {
    if (!ranges.length) return;
    setIndex((i) => (i + delta + ranges.length) % ranges.length);
  };

  return (
    <div className="tcr-find tcr-skip-find" role="search">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      <input
        ref={inputRef}
        value={query}
        placeholder="Find in chat"
        aria-label="Find in chat"
        onChange={(e) => { startInMessage.current = false; setQuery(e.target.value); setIndex(0); }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          if (e.key === 'Escape') { e.preventDefault(); onClose(); }
        }}
      />
      <span className="tcr-find-count">{query.trim() ? (ranges.length ? `${index + 1} of ${ranges.length}` : 'No results') : ''}</span>
      <button type="button" title="Previous (Shift+Enter)" aria-label="Previous match" disabled={!ranges.length} onClick={() => step(-1)}>
        <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 6.2 5 3.7l2.5 2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <button type="button" title="Next (Enter)" aria-label="Next match" disabled={!ranges.length} onClick={() => step(1)}>
        <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 3.8 5 6.3l2.5-2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <button type="button" title="Close (Esc)" aria-label="Close find" onClick={onClose}>
        <svg width="9" height="9" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1l6 6M7 1 1 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Message rail and jump to latest
// ---------------------------------------------------------------------------

/**
 * A tick down the left edge for each of your messages; click one to jump
 * there. Hover shows its first words.
 */
export function MessageRail({ scroller, turns, revision, onJump }: { scroller: HTMLElement | null; turns: { id: string; text: string }[]; revision: unknown; onJump?: (id: string) => void }) {
  const [marks, setMarks] = useState<{ id: string; top: number; text: string }[]>([]);
  const [viewport, setViewport] = useState({ top: 0, height: 1 });
  useEffect(() => {
    if (!scroller) return;
    let frame = 0;
    const updateViewport = () => {
      const height = Math.max(1, scroller.scrollHeight);
      setViewport({ top: scroller.scrollTop / height, height: scroller.clientHeight / height });
    };
    const measure = () => {
      const height = scroller.scrollHeight || 1;
      const origin = scroller.getBoundingClientRect().top;
      const next = turns
        .map((turn) => {
          const message = scroller.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turn.id)}"]`);
          // The row, not the message in it: measuring inside a row that is off
          // screen makes the browser lay that row out.
          const el = message?.closest('.tcs-item') ?? message;
          // offsetTop can be relative to a card or pane rather than this scroll
          // container. Rects plus scrollTop stay correct in every chat layout.
          return el ? { id: turn.id, top: (el.getBoundingClientRect().top - origin + scroller.scrollTop) / height, text: turn.text } : null;
        })
        .filter((m): m is { id: string; top: number; text: string } => m != null);
      setMarks(next);
      updateViewport();
    };
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; updateViewport(); });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(scroller.firstElementChild ?? scroller);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, [scroller, turns, revision]);
  if (marks.length < 2 || viewport.height >= 1) return null;
  const current = marks.filter((mark) => mark.top <= viewport.top + viewport.height * 0.3).at(-1)?.id ?? marks[0]?.id;
  return (
    <nav className="tcr-rail tcr-skip-find" aria-label="Your messages">
      {marks.map((mark) => (
        <button
          key={mark.id}
          type="button"
          className="tcr-rail-mark"
          aria-current={current === mark.id ? 'location' : undefined}
          title={mark.text.slice(0, 120)}
          aria-label={`Jump to: ${mark.text.slice(0, 60)}`}
          onClick={() => {
            if (onJump) { onJump(mark.id); return; }
            const target = scroller?.querySelector(`[data-turn-id="${CSS.escape(mark.id)}"]`);
            if (scroller && target) scroller.scrollTo({ top: target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 16, behavior: 'smooth' });
          }}
        />
      ))}
    </nav>
  );
}

export function JumpToLatest({ unread, onClick }: { unread: number; onClick: () => void }) {
  return (
    <button type="button" className="tcr-jump" onClick={onClick} title="Jump to latest (End)">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12l7 7 7-7" /></svg>
      {unread > 0 ? (unread === 1 ? '1 new message' : `${unread} new messages`) : 'Jump to latest'}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Composer menus
// ---------------------------------------------------------------------------

/** A skill or custom command an agent CLI loads (backend `chat_list_skills`). */
export interface ChatSkillEntry {
  name: string;
  description: string;
  /**
   * `builtin`: one of the CLI's own commands, from Claude Code's live list.
   * `other`: only another agent loads it. `plugin`: an installed plugin.
   * `prompt`: the user's own saved prompt; picking it writes its text.
   */
  kind: 'prompt' | 'skill' | 'command' | 'builtin' | 'other' | 'plugin';
  source: string;
  insert: string;
}

export type ComposerSuggestion =
  | { kind: 'thread'; id: string; title: string; agent: string }
  | { kind: 'bot'; id: string; name: string; about?: string }
  | { kind: 'command'; command: SlashCommand }
  | { kind: 'skill'; skill: ChatSkillEntry }
  | { kind: 'file'; path: string };

const SKILL_SECTIONS: [ChatSkillEntry['kind'], string][] = [
  ['prompt', 'Saved prompts'],
  ['skill', 'Skills'],
  ['command', 'Custom commands'],
  ['plugin', 'Plugins'],
  ['other', 'Skills from other agents'],
];

/** Skill rows in the order of their menu sections. */
export function skillSuggestions(skills: ChatSkillEntry[]): ComposerSuggestion[] {
  return SKILL_SECTIONS.flatMap(([kind]) => skills.filter((skill) => skill.kind === kind).map((skill) => ({ kind: 'skill' as const, skill })));
}

/** The text that sends a picked row as is; null when picking writes something else. */
export function suggestionCommand(item: ComposerSuggestion | undefined): string | null {
  if (item?.kind === 'command') return item.command.name;
  return item?.kind === 'skill' && item.skill.kind !== 'prompt' && item.skill.insert.startsWith(item.skill.name) ? item.skill.name : null;
}

function suggestionKey(item: ComposerSuggestion): string {
  if (item.kind === 'thread') return 'thread:' + item.id;
  if (item.kind === 'bot') return 'bot:' + item.id;
  if (item.kind === 'command') return `c:${item.command.name}`;
  if (item.kind === 'skill') return `s:${item.skill.kind}:${item.skill.name}`;
  return `f:${item.path}`;
}

function suggestionSection(item: ComposerSuggestion): string {
  if (item.kind === 'thread') return 'Threads';
  if (item.kind === 'bot') return 'Bots';
  if (item.kind === 'command') return 'Commands';
  if (item.kind === 'skill') return SKILL_SECTIONS.find(([kind]) => kind === item.skill.kind)?.[1] ?? 'Skills';
  return 'Files and folders';
}

function sourceLabel(source: string): string {
  if (source === 'project') return 'Project';
  if (source === 'user') return 'Personal';
  if (source === 'system') return 'Built in';
  return source;
}

/** The composer's `/`, `$` and `@` menu, in sections: commands, skills, custom commands, files. */
export function ComposerMenu({
  items,
  active,
  onPick,
  onHover,
  title,
  onOpenFolder,
}: {
  items: ComposerSuggestion[];
  active: number;
  onPick: (item: ComposerSuggestion) => void;
  onHover: (index: number) => void;
  title: string;
  onOpenFolder?: (path: string) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('.tcr-suggest-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const sections = new Set(items.map(suggestionSection));
  return (
    <div className="tcr-suggest terminal-chat-menu" role="listbox" aria-label={title} ref={listRef}>
      {sections.size <= 1 && <div className="tcr-suggest-title">{title}</div>}
      {items.map((item, index) => {
        const section = suggestionSection(item);
        const header = sections.size > 1 && (index === 0 || suggestionSection(items[index - 1]) !== section);
        return [
          header ? <div key={`h-${section}`} className="tcr-suggest-section">{section}</div> : null,
          <button
            key={suggestionKey(item)}
            type="button"
            role="option"
            aria-selected={index === active}
            className={`tcr-suggest-item${index === active ? ' active' : ''}${item.kind === 'command' && item.command.name === '/permissions' ? ' user-only' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onHover(index)}
            onClick={() => onPick(item)}
            title={item.kind === 'skill' ? item.skill.description : undefined}
          >
            {item.kind === 'command' && (
              <>
                <span className="tcr-suggest-name">{item.command.name}</span>
                <span className="tcr-suggest-desc">{item.command.description}</span>
              </>
            )}
            {item.kind === 'skill' && (
              <>
                <span className="tcr-suggest-name">{item.skill.name}</span>
                <span className="tcr-suggest-desc">{item.skill.description}</span>
                {item.skill.source && <span className="tcr-suggest-badge">{sourceLabel(item.skill.source)}</span>}
              </>
            )}
            {item.kind === 'thread' && <>
              <span className="tcr-suggest-name">{item.title}</span>
              <span className="tcr-suggest-desc">{item.agent}</span>
            </>}
            {item.kind === 'bot' && <>
              <span className="tcr-suggest-name">{item.name}</span>
              <span className="tcr-suggest-desc">{item.about || 'Bot'}</span>
            </>}
            {item.kind === 'file' && (item.path.endsWith('/') ? (
              <>
                <svg className="tcr-suggest-folder" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
                <span className="tcr-suggest-name">{baseName(item.path.slice(0, -1))}/</span>
                <span className="tcr-suggest-desc">{dirName(item.path.slice(0, -1))}</span>
                {onOpenFolder && (
                  <span
                    className="tcr-suggest-open"
                    title="Open this folder (Right arrow)"
                    onClick={(e) => { e.stopPropagation(); onOpenFolder(item.path); }}
                  >
                    Open ›
                  </span>
                )}
              </>
            ) : (
              <>
                <span className="tcr-suggest-name">{baseName(item.path)}</span>
                <span className="tcr-suggest-desc">{dirName(item.path)}</span>
              </>
            ))}
          </button>,
        ];
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Queued follow-ups
// ---------------------------------------------------------------------------

export function QueueCards({
  queue,
  onEdit,
  onDelete,
  onMove,
  onSendNow,
  paused = false,
  onResume,
}: {
  queue: QueuedMessage[];
  onEdit: (id: number, text: string) => void;
  onDelete: (id: number) => void;
  onMove: (id: number, delta: -1 | 1) => void;
  onSendNow: (id: number) => void;
  /** The last turn failed, so nothing is sent until Resume. */
  paused?: boolean;
  onResume?: () => void;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const [text, setText] = useState('');
  return (
    <div className="tcr-queue" aria-label="Queued messages">
      <div className="tcr-queue-title">
        {paused
          ? `${queue.length === 1 ? '1 message is' : `${queue.length} messages are`} on hold because the last turn failed`
          : queue.length === 1 ? '1 message waits for this turn to end' : `${queue.length} messages wait for this turn to end`}
        {paused && onResume && (
          <button type="button" className="tcr-link-btn" onClick={onResume} style={{ marginLeft: 8 }}>Resume</button>
        )}
      </div>
      {queue.map((message, index) => (
        <div key={message.id} className="tcr-queue-card">
          {editing === message.id ? (
            <textarea
              className="tcr-queue-edit"
              value={text}
              autoFocus
              rows={Math.min(6, Math.max(1, text.split('\n').length))}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (text.trim()) onEdit(message.id, text.trim());
                  setEditing(null);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditing(null);
                }
              }}
              onBlur={() => {
                if (text.trim()) onEdit(message.id, text.trim());
                setEditing(null);
              }}
            />
          ) : (
            <div className="tcr-queue-text" onDoubleClick={() => { setEditing(message.id); setText(message.text); }}>
              {message.images.length > 0 && <span className="tcr-queue-images">{message.images.length === 1 ? '1 image' : `${message.images.length} images`}</span>}
              {message.text}
            </div>
          )}
          <div className="tcr-queue-actions">
            <button type="button" title="Edit" aria-label="Edit queued message" onClick={() => { setEditing(message.id); setText(message.text); }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
            </button>
            <button type="button" title="Move up" aria-label="Move up" disabled={index === 0} onClick={() => onMove(message.id, -1)}>
              <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 6.2 5 3.7l2.5 2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            <button type="button" title="Move down" aria-label="Move down" disabled={index === queue.length - 1} onClick={() => onMove(message.id, 1)}>
              <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 3.8 5 6.3l2.5-2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            <button type="button" title="Send now, into the running turn" aria-label="Send now" onClick={() => onSendNow(message.id)}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
            </button>
            <button type="button" title="Delete" aria-label="Delete queued message" onClick={() => onDelete(message.id)}>
              <svg width="9" height="9" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1l6 6M7 1 1 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Usage limit
// ---------------------------------------------------------------------------

function countdown(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

export function UsageLimitRow({
  limit,
  autoContinue,
  onToggleAuto,
  onContinue,
}: {
  limit: UsageLimit;
  autoContinue: boolean;
  onToggleAuto: (on: boolean) => void;
  onContinue: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const waiting = limit.resetsAt != null && limit.resetsAt > now;
  return (
    <div className="tcr-limit" role="status">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      <span className="tcr-limit-text">
        <strong>Usage limit reached</strong>
        <span>
          {limit.resetsAt
            ? waiting ? `Resets at ${formatClock(limit.resetsAt, now)} (in ${countdown(limit.resetsAt - now)})` : 'The limit should have reset'
            : limit.text}
        </span>
      </span>
      <label className="tcr-limit-auto" title={limit.resetsAt ? 'Send "Continue where you left off." when the limit resets' : 'The reset time is unknown, so it cannot continue on its own'}>
        <input type="checkbox" checked={autoContinue} disabled={!limit.resetsAt} onChange={(e) => onToggleAuto(e.target.checked)} />
        Continue when it resets
      </label>
      <button type="button" className="tcr-link-btn" onClick={onContinue}>Continue now</button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Message actions, timestamps, selection quote, suggestions
// ---------------------------------------------------------------------------

/**
 * Which message the pointer is on, tracked from pointer MOVEMENT rather than CSS
 * `:hover`. `:hover` follows whatever is under a still pointer, so while a reply
 * streams and the chat scrolls to the newest text, the "hovered" message kept
 * changing and each message's timestamp flickered on and off. Here the mark only
 * changes when the pointer actually moves (or leaves), so scrolling cannot
 * change it. CSS reads `[data-hot]` on the `.tcr-msg`.
 */
const hotMessage = new WeakMap<HTMLElement, HTMLElement | null>();

export function markPointerMessage(event: React.PointerEvent<HTMLElement>): void {
  const root = event.currentTarget;
  const next = event.target instanceof Element ? event.target.closest<HTMLElement>('.tcr-msg') : null;
  const previous = hotMessage.get(root) ?? null;
  if (previous === next) return;
  previous?.removeAttribute('data-hot');
  next?.setAttribute('data-hot', '');
  hotMessage.set(root, next);
}

export function clearPointerMessage(event: React.PointerEvent<HTMLElement>): void {
  const root = event.currentTarget;
  hotMessage.get(root)?.removeAttribute('data-hot');
  hotMessage.set(root, null);
}

export function MessageActions({
  text,
  time,
  replyId,
  onResend,
  canResend = true,
  resendNote = 'Sends as a new message.',
  onFork,
  onReply,
  onSavePrompt,
  align = 'start',
  show = 'hover',
}: {
  text: string;
  time?: number | null;
  replyId?: string;
  onResend?: (text: string) => Promise<boolean | void>;
  canResend?: boolean;
  /** What sending the edit does, shown under the editor. */
  resendNote?: string;
  onFork?: () => void;
  onReply?: (text: string) => void;
  onSavePrompt?: (text: string) => void;
  align?: 'start' | 'end';
  /** When the chat thread shows the row. It keeps its space either way, so rows do not jump. */
  show?: 'hover' | 'never';
}) {
  const [copied, setCopied] = useState(false);

  const [copyError, setCopyError] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [editError, setEditError] = useState('');
  const editButton = useRef<HTMLButtonElement>(null);
  const editedText = edit?.trim() ?? '';
  const changed = Boolean(editedText && editedText !== text.trim());

  function closeEditor() {
    setEdit(null);
    setEditError('');
    requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
  }

  async function resend() {
    if (!onResend || !canResend || !changed || sending) return;
    setSending(true);
    setEditError('');
    try {
      if (await onResend(editedText) !== false) closeEditor();
    } catch (error) {
      setEditError(error instanceof Error ? error.message : 'Could not send the edited request.');
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <div className={`tcr-actions ${align} tcr-skip-find`} data-show={show}>
        {text.trim() && <button
          type="button"
          title={copied ? 'Copied' : copyError ? 'Copy failed. Try again' : 'Copy message'}
          aria-label={copied ? 'Copied message' : 'Copy message'}
          onClick={() => {
            setCopyError(false);
            void copyTextToClipboard(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }, () => setCopyError(true));
          }}
        >
          {copied
            ? <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 6.2 2.3 2.3 4.7-5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
            : <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></svg>}
        </button>}
        {replyId && text.trim() && <ReplyPlayback id={replyId} text={text} />}
        {onResend && text.trim() && (
          <button ref={editButton} type="button" aria-label="Edit request" title="Edit request" aria-expanded={edit !== null}
            onClick={() => { if (edit === null) setEdit(text); else if (!sending) closeEditor(); }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m14 6 4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z" /></svg>
          </button>
        )}
        {onReply && text.trim() && (
          <button type="button" title="Reply" aria-label="Reply" onClick={() => onReply(text)}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 17-6-6 6-6M3 11h11a7 7 0 0 1 7 7v1" /></svg>
          </button>
        )}
        {onSavePrompt && text.trim() && (
          <button type="button" title="Save as prompt" aria-label="Save as prompt" onClick={() => onSavePrompt(text)}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4.5L6 21Z" /></svg>
          </button>
        )}
        {onFork && (
          <button type="button" title="Fork from here" aria-label="Fork conversation" onClick={onFork}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="6" cy="5" r="2" /><circle cx="18" cy="5" r="2" /><circle cx="12" cy="19" r="2" /><path d="M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7M12 12v5" /></svg>
          </button>
        )}
        {time != null && <span className="tcr-time">{formatMessageTimestamp(time)}</span>}
      </div>
      {edit !== null && <form className="tcr-request-editor tcr-skip-find" onSubmit={(event) => { event.preventDefault(); void resend(); }}>
        <textarea autoFocus aria-label="Edit request" rows={3} value={edit} disabled={sending}
          onChange={(event) => setEdit(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !sending) {
              event.preventDefault();
              event.stopPropagation();
              closeEditor();
            }
          }} />
        {editError && <p role="alert">{editError}</p>}
        <div className="tcr-request-editor-footer">
          <span>{resendNote}</span>
          <button type="button" disabled={sending} onClick={closeEditor}>Cancel</button>
          <button className="tcr-send-revision" type="submit" disabled={!canResend || !changed || sending}>{sending ? 'Sending…' : 'Send revision'}</button>
        </div>
      </form>}
    </>
  );
}

function ReplyPlayback({ id, text }: { id: string; text: string }) {
  const reading = useStore(readAloudMessageId) === id;
  const suppressed = useStore(readAloudSuppressed);
  const { engine } = useStore(readAloudSettings);
  if (suppressed) return null;
  if (!reading && engine === 'system' && !readAloudSupported()) return null;
  const label = reading ? 'Stop reading' : 'Read reply aloud';
  return (
    <button type="button" title={label} aria-label={label} aria-pressed={reading} onClick={() => toggleReadAloud(id, text)}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        {reading ? <rect x="6" y="6" width="12" height="12" rx="2" /> : <path d="M7 5a1 1 0 0 1 1.5-.9l12 7a1 1 0 0 1 0 1.8l-12 7A1 1 0 0 1 7 19Z" />}
      </svg>
    </button>
  );
}

/**
 * Buttons over text selected in the conversation: quote it in this chat, or
 * (with `onAsk`) ask about it in a side chat.
 */
export function SelectionQuote({ container, onQuote, onAsk }: { container: HTMLElement | null; onQuote: (text: string) => void; onAsk?: (text: string, question: string) => void }) {
  // Kept apart from the selection, which typing in the question box clears.
  const [asking, setAsking] = useState<{ x: number; y: number; text: string } | null>(null);
  const [question, setQuestion] = useState('');
  const pairWidth = onAsk ? 250 : 90;
  const [spot, setSpot] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    if (!container) return;
    const update = () => {
      const selection = window.getSelection();
      const text = selection?.toString().trim() ?? '';
      if (!selection || !text || selection.rangeCount === 0 || !container.contains(selection.anchorNode)) {
        setSpot(null);
        return;
      }
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      const box = container.getBoundingClientRect();
      setSpot({ x: Math.max(8, Math.min(box.width - pairWidth, rect.left - box.left + rect.width / 2 - (onAsk ? 120 : 40))), y: rect.top - box.top - 34, text });
    };
    const onUp = () => requestAnimationFrame(update);
    container.addEventListener('mouseup', onUp);
    document.addEventListener('selectionchange', onUp);
    return () => {
      container.removeEventListener('mouseup', onUp);
      document.removeEventListener('selectionchange', onUp);
    };
  }, [container, pairWidth]);
  if (asking && onAsk) {
    const close = () => setAsking(null);
    return (
      <form
        className="tcr-ask tcr-skip-find"
        style={{ left: Math.max(8, Math.min(asking.x, (container?.clientWidth ?? 340) - 328)), top: Math.max(4, asking.y) }}
        onSubmit={(e) => {
          e.preventDefault();
          onAsk(asking.text, question.trim());
          close();
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          close();
        }}
      >
        <input
          autoFocus
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about this, or leave empty to explain it"
          aria-label="Question for the side chat"
        />
        <button type="submit">Ask</button>
        <button type="button" className="tcr-ask-close" aria-label="Cancel" onClick={close}>×</button>
      </form>
    );
  }
  if (!spot) return null;
  return (
    <div className="tcr-quotes tcr-skip-find" style={{ left: spot.x, top: Math.max(4, spot.y) }}>
      <button
        type="button"
        className="tcr-quote"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          onQuote(spot.text);
          window.getSelection()?.removeAllRanges();
          setSpot(null);
        }}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 7h4v4c0 3-1.5 5-4 6l-.8-1.4C7.6 14.8 8.3 13.6 8.4 12H7zm8 0h4v4c0 3-1.5 5-4 6l-.8-1.4c1.4-.8 2.1-2 2.2-3.6H15z" /></svg>
        Add to chat
      </button>
      {onAsk && (
        <button
          type="button"
          className="tcr-quote"
          title="Ask about this in a side chat. It only answers; it does no work."
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setQuestion('');
            setAsking(spot);
            setSpot(null);
          }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11h-8l-4 4v-4H4z" /></svg>
          Ask in side chat
        </button>
      )}
    </div>
  );
}

const STARTERS = [
  'Explain how this project is structured',
  'Review my uncommitted changes',
  'Find and fix a bug in',
  'Write tests for',
];

export function SuggestedPrompts({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="tcr-starters">
      {STARTERS.map((text) => (
        <button key={text} type="button" onClick={() => onPick(text.endsWith(' in') || text.endsWith(' for') ? `${text} ` : text)}>{text}</button>
      ))}
    </div>
  );
}

/** A thin divider above the first message that arrived while you were away. */
export function NewMessagesLine() {
  return <div className="tcr-new-line tcr-skip-find" role="separator"><span>New</span></div>;
}

/**
 * The preview card for a link the pointer rests on (Settings > Chat > Link
 * previews), placed under the link and kept on screen.
 */
export function LinkHoverCard({ url, rect, onEnter, onLeave }: { url: string; rect: DOMRect; onEnter: () => void; onLeave: () => void }) {
  const width = 340;
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left));
  const below = rect.bottom + 6;
  const top = below + 120 > window.innerHeight ? Math.max(8, rect.top - 126) : below;
  return (
    <div className="tcr-link-hover tcr-skip-find" style={{ left, top }} onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <LinkPreviewCard url={url} />
    </div>
  );
}

/** A slash command the user ran, as a compact row rather than a message bubble. */
export function CommandRow({ text }: { text: string }) {
  const [name, ...rest] = text.trim().split(/\s+/);
  return (
    <div className="tcr-command">
      <span className="tcr-command-chip">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m7 20 10-16" /></svg>
        <span className="tcr-command-name">{name.replace(/^\//, '')}</span>
        {rest.length > 0 && <span className="tcr-command-args">{rest.join(' ')}</span>}
      </span>
    </div>
  );
}

/** What a slash command printed, as Orca's command-output card. */
export function CommandOutput({ text }: { text: string }) {
  const lines = text.split('\n');
  const [open, setOpen] = useState(lines.length <= 18);
  return (
    <div className={`tcr-command-output${open ? ' open' : ''}`}>
      <pre>{open ? text : lines.slice(0, 18).join('\n')}</pre>
      {!open && <button type="button" className="tcr-link-btn" onClick={() => setOpen(true)}>Show all</button>}
    </div>
  );
}
