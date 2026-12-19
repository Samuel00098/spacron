import { invoke } from '@tauri-apps/api/core';
import { backendInvoke } from '$lib/services/backend';
import ArenaDelete from '../workspace/ArenaDelete';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { useThemeStore } from '$lib/stores/zustand/theme';
import { arenaChatErrors, arenaSending, type ArenaCompetitor, type ArenaRun } from '$lib/stores/agentArena';
import { getStructuredChat, subscribeStructuredChat } from '$lib/services/structured-chat/registry';
import { answerStructuredApproval, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';
import PermissionCard from '../terminal/PermissionCard';
import { AskCard } from '../terminal/AskCard';
import { findPaneForRecord, recordItemsSnapshot, structuredSessions } from '$lib/services/structured-chat/session-store';
import {
  ensureStandaloneRecordStarted, hydrateStandaloneVirtualPane,
  sendStandaloneStructuredMessage, virtualPaneForStandaloneRecord,
} from '$lib/services/structured-chat/standalone-structured';
import TerminalChatView from '../terminal/TerminalChatView';
import Dropdown from '../shared/Dropdown';
import { AgentBrandMark } from '../shared/useAgentBrand';
import '../workspace/StandaloneChats.css';

type Entry = { modified?: string; name: string; is_dir: boolean; path: string };

const FileViewer = lazy(() => import('../workspace/ChatFileViewer'));

function syncArenaPreviewTheme(iframe: HTMLIFrameElement | null, src: string, themeType: 'light' | 'dark') {
  const win = iframe?.contentWindow;
  if (!win || !src) return;
  let targetOrigin = '*';
  try { targetOrigin = new URL(src).origin; } catch { /* keep * */ }
  const isLight = themeType === 'light'
    || (typeof document !== 'undefined' && document.documentElement.classList.contains('light-theme'));
  const style = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null;
  const thumb = style?.getPropertyValue('--scrollbar-thumb').trim()
    || (isLight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.10)');
  const thumbHover = isLight
    ? 'rgba(0, 0, 0, 0.24)'
    : style?.getPropertyValue('--scrollbar-thumb-hover').trim() || 'rgba(255, 255, 255, 0.22)';
  const parentBg = iframe?.parentElement ? getComputedStyle(iframe.parentElement).backgroundColor : '';
  const track = parentBg && parentBg !== 'rgba(0, 0, 0, 0)' && parentBg !== 'transparent'
    ? parentBg
    : (isLight ? '#ffffff' : '#111111');
  try {
    win.postMessage({
      type: 'forge-preview:theme',
      theme: isLight ? 'light' : 'dark',
      applyColorScheme: false,
      scrollbarThumb: thumb,
      scrollbarThumbHover: thumbHover,
      scrollbarTrack: track,
    }, targetOrigin);
  } catch { /* ignore detached iframe */ }
}

function OutputPreview({ folder, title, chatId, close, linked }: {
  folder: string; title: string; chatId?: string; linked?: string; close: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const themeType: 'light' | 'dark' = useThemeStore(s => s.activeTheme?.type === 'light' ? 'light' : 'dark');
  const [folders, setFolders] = useState<string[]>([folder]);
  const [initial] = useState(() => linked ? {
    path: linked, name: linked.split(/[\\/]/).pop() || linked, is_dir: false,
  } : undefined);
  const dir = folders[folders.length - 1];
  const [entries, setEntries] = useState<Entry[]>([]);
  const [file, setFile] = useState<Entry>();
  const [message, setMessage] = useState('Looking for outputs...');
  const [url, setUrl] = useState('');
  const [fallback, setFallback] = useState(false);
  const answer = chatId && [...recordItemsSnapshot(chatId)].reverse().find(item => item.kind === 'assistant' && item.text)?.text;

  useEffect(() => {
    let closed = false;
    setFile(undefined);
    setEntries([]);
    setMessage('Looking for outputs...');
    void (async () => {
      const list = async (path: string) => (await backendInvoke<Entry[]>('fs_read_dir', { path }))
        .filter(e => !e.name.startsWith('.') && e.name !== 'node_modules');
      const files = dir ? await list(dir).catch(err => {
        if (initial && dir === folder) return [] as Entry[];
        throw err;
      }) : [];
      if (closed) return;
      const index = (items: Entry[]) => items.find(e => !e.is_dir && /^index\.html?$/i.test(e.name));
      const output = files.find(e => e.is_dir && ['dist', 'build', 'out'].includes(e.name));
      const built = output && index(await list(output.path).catch(() => []));
      if (closed) return;
      if (built) files.unshift({ ...built, name: output!.name + '/' + built.name });
      if (dir === folder && initial && !files.some(e => e.path === initial.path)) files.unshift(initial);
      setEntries(files);
      const first = index(files) ?? files.filter(e => !e.is_dir)
        .sort((a,b) => Number(b.modified ?? 0) - Number(a.modified ?? 0))[0];
      setFile(dir === folder ? initial ?? first : first);
      setMessage(files.length ? 'Select a file or folder.' : 'No files yet. Refresh after the agent saves an output.');
    })().catch(() => { if (!closed) setMessage('Could not read this folder. Refresh to try again.'); });
    return () => { closed = true; };
  }, [dir, folder, initial]);

  const path = file?.path;
  const html = !!path && /\.html?$/i.test(path);
  useEffect(() => {
    let closed = false;
    let key: string | undefined;
    setUrl('');
    setFallback(false);
    if (!html) return;
    const stop = (id: string) => void invoke('preview_arena_stop', { key: id }).catch(() => {});
    void invoke<[string, string]>('preview_arena_start', { path }).then(([src, id]) => {
      if (closed) return stop(id);
      key = id;
      setUrl(src);
    }).catch(() => { if (!closed) setFallback(true); });
    return () => { closed = true; if (key) stop(key); };
  }, [path, html]);

  const postTheme = useCallback(() => {
    syncArenaPreviewTheme(frameRef.current, url, themeType);
  }, [url, themeType]);

  useEffect(() => {
    postTheme();
  }, [postTheme]);

  return <>
    <div className="arena-controls">
      {folders.length > 1 && <button onClick={() => setFolders(folders.slice(0,-1))}>Up</button>}
      <Dropdown
        ariaLabel={'Output for ' + title}
        value={path ?? ''}
        placeholder={answer ? 'Latest response' : 'Select output'}
        boundarySelector=".arena-match"
        disableTooltips
        options={[
          { value: '', label: answer ? 'Latest response' : 'Select output' },
          ...entries.map(e => ({ value: e.path, label: e.name + (e.is_dir ? '/' : '') })),
        ]}
        onChange={value => {
          const next = entries.find(e => e.path === value);
          if (next?.is_dir) setFolders([...folders, next.path]);
          else setFile(next);
        }}
      />
    </div>
    {!file ? <pre className="arena-response">{answer || message}</pre> :
      html && !fallback ? url ? <iframe ref={frameRef} className="arena-site" aria-label={title} src={url}
        onLoad={postTheme}
        sandbox="allow-scripts allow-forms allow-same-origin" /> : <p role="status">Opening preview...</p>
      : <div className="arena-file">
        {fallback && <small>Static preview. Restart Spacron for interactive HTML.</small>}
        <Suspense fallback={<p>Opening file...</p>}>
          <FileViewer key={file.path} path={file.path} label={file.name} readOnly onClose={close} />
        </Suspense>
      </div>}
  </>;
}

type Rates = [number, number, number];

function Metrics({ id }: { id: string }) {
  const record = useStore(structuredSessions)[id];
  const metrics = record?.arenaMetrics;
  const running = record && (record.lifecycle === 'starting' || record.lifecycle === 'working')
    && findPaneForRecord(id) !== null;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const model = metrics?.usage ? metrics.reportedModel || record.model : null;
  const [rates, setRates] = useState<Rates | null>(null);
  useEffect(() => {
    let active = true;
    setRates(null);
    if (model) void invoke<Rates | null>('stats_model_rate', { model })
      .then(value => { if (active) setRates(value); }).catch(() => {});
    return () => { active = false; };
  }, [model]);
  const end = running ? now : record?.updatedAt;
  const ms = metrics ? metrics.elapsed + (metrics.since == null ? 0 : end - metrics.since)
    : end - record?.createdAt;
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const duration = Number.isFinite(seconds) ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : '—';
  const usage = metrics?.usage;
  const estimate = rates && usage ? (Math.max(0, usage.input - usage.cached) * rates[0]
    + usage.output * rates[1] + usage.cached * rates[2]) / 1e6 : null;
  const money = (amount: number, currency = 'USD') =>
    (currency === 'USD' ? '$' : currency + ' ') + amount.toFixed(amount > 0 && amount < 0.01 ? 4 : 2);
  const cost = metrics?.cost;
  const tokens = metrics?.tokens ?? (usage ? usage.input + usage.output : null);
  return <span className="arena-metrics" title="Used is the provider-reported cost. Expected is the estimated USD price of reported tokens at model rates.">
    Time {duration} · Used {cost ? money(cost.amount, cost.currency) : 'unreported'}
    {' · Expected '}{estimate == null ? 'unavailable' : '~' + money(estimate)}
    {tokens != null && ' · ' + tokens.toLocaleString() + ' tokens'}
  </span>;
}

function LinkPreview({ href, title }: { href: string; title: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const themeType: 'light' | 'dark' = useThemeStore(s => s.activeTheme?.type === 'light' ? 'light' : 'dark');
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void (async () => {
      const { parseLocalPreviewUrl, ensureLocalDevProxy } = await import('$lib/stores/preview');
      if (!/^https?:\/\//i.test(href)) throw new Error('Unsupported URL');
      const local = parseLocalPreviewUrl(href);
      if (!local) {
        if (active) setSrc(href);
        return;
      }
      const port = await ensureLocalDevProxy(local.port, local.host);
      if (!port) throw new Error('Server unavailable');
      if (active) setSrc('http://127.0.0.1:' + port + local.path);
    })().catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [href]);
  const postTheme = useCallback(() => {
    syncArenaPreviewTheme(frameRef.current, src, themeType);
  }, [src, themeType]);
  useEffect(() => {
    postTheme();
  }, [postTheme]);
  return <>
    <div className="arena-controls">
      <button onClick={() => void invoke('preview_open_in_browser', { url: href }).catch(() => setFailed(true))}>
        Open in browser
      </button>
    </div>
    {src ? <iframe ref={frameRef} aria-label={title} className="arena-site" sandbox="allow-scripts allow-forms" src={src} onLoad={postTheme} />
      : <p role="status">{failed ? 'Could not load link.' : 'Opening link...'}</p>}
  </>;
}

function CompetitorChat({ run, competitor, preview, expanded, hidden, toggle, expand, index }: {
  run: ArenaRun; competitor: ArenaCompetitor; preview: boolean; expanded: boolean; hidden: boolean;
  toggle: () => void; expand: () => void; index: number;
}) {
  const [href, setHref] = useState<string>();
  const [linked, setLinked] = useState<string>();
  const [revision, refresh] = useState(0);
  const sessions = useStore(structuredSessions);
  const errors = useStore(arenaChatErrors);
  const { chatId, command, name, model } = competitor;
  const record = chatId ? sessions[chatId] : null;
  const pane = record ? virtualPaneForStandaloneRecord(record.id) : null;
  const live = !!record && findPaneForRecord(record.id) !== null
    && (record.lifecycle === 'ready' || record.lifecycle === 'working');
  const error = competitor.error || (chatId && errors[chatId]);

  useEffect(() => {
    // Reopening a run restores its transcript without sending another prompt.
    if (chatId) void hydrateStandaloneVirtualPane(chatId);
  }, [chatId]);

  return <section className="arena-chat" hidden={hidden} aria-label={name}>
    <header>
      <AgentBrandMark command={command} name={name} className="bots-agent-mark" />
      <strong>{name}</strong>
      <span>{record?.arenaMetrics?.reportedModel || record?.model || model || 'Model unavailable'}</span>
      <small>Reasoning: {record?.effort || competitor.effort || 'Default'}</small>
      <small>{record?.lifecycle}</small>
      <button className="arena-preview-toggle" onClick={() => { setHref(undefined); toggle(); }}>{preview ? 'Chat' : 'Preview'}</button>
    </header>
    <div className="arena-controls">
      {chatId && <Metrics id={chatId} />}
      <ArenaDelete run={run} competitor={competitor} />
      {preview && <>
        <button onClick={() => refresh(n => n + 1)}>Refresh</button>
        <button onClick={expand}>{expanded ? 'Restore' : 'Expand'}</button>
      </>}
    </div>
    {preview && href && <LinkPreview key={revision} href={href} title={name + ' link preview'} />}
    {preview && !href && <OutputPreview linked={linked} chatId={chatId} close={toggle} key={revision} folder={competitor.worktreePath || record?.cwd || ''}
      title={name + ' preview ' + (index + 1)} />}
    {!preview && error && <p role="alert">{error}</p>}
    {!preview && !chatId && !error && <p>{competitor.worktreePath || 'No saved chat for this run.'}</p>}
    {record && pane !== null ? <div hidden={preview} className="standalone-structured-panel">
      <TerminalChatView sessionId={pane} agentPreset={command} cwd={record.cwd}
        onOpenUrl={url => {
          if (!/^https?:\/\//i.test(url)) return;
          setHref(url);
          if (!preview) toggle();
        }}
        onPreviewFile={path => { setHref(undefined); setLinked(path); if (!preview) toggle(); }}
        isRunning={live} structuredAgent={record.provider} lazyStart={!live}
        pendingModel={record.model} pendingEffort={record.effort}
        onLazySend={(text, images) => sendStandaloneStructuredMessage(record.id, text, images)}
        onEnsureStarted={() => ensureStandaloneRecordStarted(record.id)} />
    </div> : !preview && chatId && !error && <p>This chat is no longer available.</p>}
  </section>;
}

function AnonymousRequests({ record, pane }: { record: StructuredSessionRecord; pane: number }) {
  const [, refresh] = useState(0);
  useEffect(() => subscribeStructuredChat(record.provider, () => refresh(n => n + 1)), [record.provider]);
  const state = getStructuredChat(record.provider, pane);
  return <>{state?.approvals.map(request => request.questions?.length
    ? <AskCard key={request.requestId} questions={request.questions}
        onSubmit={answers => void answerStructuredApproval(pane, request.requestId, 'accept', undefined, undefined, answers)}
        onSkip={() => void answerStructuredApproval(pane, request.requestId, 'decline')} />
    : <PermissionCard key={request.requestId} approval={request} agentLabel="A competitor" cwd={record.cwd}
        onAnswer={choice => void answerStructuredApproval(pane, request.requestId, choice.decision, choice.optionId, choice.label)} />
  )}</>;
}

export default function ArenaChats({ run, previewAll = false }: { run: ArenaRun; previewAll?: boolean }) {
  const sessions = useStore(structuredSessions);
  const sending = useStore(arenaSending);
  const errors = useStore(arenaChatErrors);
  const [reviewed, setReviewed] = useState<string | null>(null);
  const pending = run.competitors.filter(({ chatId, error }) => {
    if (!chatId || error || errors[chatId]) return false;
    const status = sessions[chatId]?.lifecycle;
    // A saved working status can outlive its process after a restart.
    return sending.has(chatId) || ((status === 'starting' || status === 'working') && findPaneForRecord(chatId) !== null);
  });
  if (reviewed === run.id) return <ReviewedChats run={run} previewAll={previewAll} />;
  const total = run.competitors.length;
  const done = total - pending.length;
  return <div className="arena-blind">
    <div>
      <h3>{pending.length ? 'Arena in progress' : 'Ready for review'}</h3>
      <progress aria-label="Arena progress" value={done} max={total} />
      <p role="status">{done} of {total} finished</p>
      <p>Review reveals the agents, models, reasoning levels and costs.</p>
      {pending.map(({ chatId }) => {
        const record = sessions[chatId!];
        const pane = record ? findPaneForRecord(record.id) : null;
        return pane == null ? null : <AnonymousRequests key={chatId} record={record} pane={pane} />;
      })}
      <button className="bots-primary" disabled={pending.length > 0} onClick={() => setReviewed(run.id)}>Review</button>
    </div>
  </div>;
}

function ReviewedChats({ run, previewAll }: { run: ArenaRun; previewAll: boolean }) {
  const [previews, setPreviews] = useState(() => new Set(previewAll ? run.competitors : []));
  const [focused, setExpanded] = useState<ArenaCompetitor | null>(null);
  const expanded = focused && run.competitors.includes(focused) ? focused : null;
  const all = run.competitors.every(c => previews.has(c));
  useEffect(() => {
    if (expanded == null) return;
    const restore = (event: KeyboardEvent) => { if (event.key === 'Escape') setExpanded(null); };
    window.addEventListener('keydown', restore);
    return () => window.removeEventListener('keydown', restore);
  }, [expanded]);
  return <>
    <div className="arena-compare">
      <button onClick={() => {
        setExpanded(null);
        setPreviews(new Set(!all || expanded ? run.competitors : []));
      }}>{expanded != null ? 'Compare all' : all ? 'Show all chats' : 'Preview all'}</button>
    </div>
    <div className="arena-chats" data-compare={all && expanded == null}>
      {run.competitors.map((competitor, i) =>
        <CompetitorChat run={run} key={competitor.chatId ?? competitor.worktreePath ?? i} competitor={competitor} index={i}
          preview={previews.has(competitor)} expanded={expanded === competitor} hidden={expanded != null && expanded !== competitor}
          expand={() => setExpanded(expanded === competitor ? null : competitor)}
          toggle={() => {
            setExpanded(null);
            const next = new Set(previews);
            if (next.has(competitor)) next.delete(competitor);
            else next.add(competitor);
            setPreviews(next);
          }} />)}
    </div>
  </>;
}
