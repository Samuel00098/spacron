import { invoke } from '@tauri-apps/api/core';
import { backendInvoke } from '$lib/services/backend';
import ArenaJudge from './ArenaJudge';
import ArenaDelete from '../workspace/ArenaDelete';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useStore } from '$lib/react/useStore';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { useThemeStore } from '$lib/stores/zustand/theme';
import { rankCompetitor, arenaChatErrors, arenaSending, type ArenaCompetitor, type ArenaRun } from '$lib/stores/agentArena';
import { findPaneForRecord, recordItemsSnapshot, structuredSessions } from '$lib/services/structured-chat/session-store';
import {
  ensureStandaloneRecordStarted, hydrateStandaloneVirtualPane,
  sendStandaloneStructuredMessage, virtualPaneForStandaloneRecord,
} from '$lib/services/structured-chat/standalone-structured';
import TerminalChatView from '../terminal/TerminalChatView';
import Dropdown from '../shared/Dropdown';
import { PanelSnow } from '../shared/HolidaySnow';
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

function latestAnswer(chatId?: string) {
  return chatId && [...recordItemsSnapshot(chatId)].reverse().find(item => item.kind === 'assistant' && item.text)?.text;
}

function OutputPreview({ folder, title, chatId, close, linked, onOpenUrl }: {
  onOpenUrl: (url: string) => void;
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
  const [page, setPage] = useState('');
  const [fallback, setFallback] = useState(false);
  const remote = Boolean(useStore(remoteTarget));
  const answer = latestAnswer(chatId);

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
    setPage('');
    setFallback(false);
    if (!html) return;
    if (remote) {
      let stopPage: (() => void) | undefined;
      void import('$lib/services/arena-remote-files').then(async m => {
        try {
          const opened = await m.openRemoteArenaPage(path);
          if (closed) return opened.stop();
          stopPage = opened.stop;
          setUrl(opened.url);
        } catch {
          // An older server cannot serve its pages, so show a bundled copy.
          const bundled = await m.remoteArenaPage(folder, path);
          if (!closed) setPage(bundled);
        }
      }).catch(() => { if (!closed) setFallback(true); });
      return () => { closed = true; stopPage?.(); };
    }
    const stop = (id: string) => void invoke('preview_arena_stop', { key: id }).catch(() => {});
    void invoke<[string, string]>('preview_arena_start', { path }).then(([src, id]) => {
      if (closed) return stop(id);
      key = id;
      setUrl(src);
    }).catch(() => { if (!closed) setFallback(true); });
    return () => { closed = true; if (key) stop(key); };
  }, [path, html, remote, folder]);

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
      html && !fallback ? page ? <iframe className="arena-site" aria-label={title} srcDoc={page}
        sandbox="allow-scripts allow-forms" /> : url ? <iframe ref={frameRef} className="arena-site" aria-label={title} src={url}
        onLoad={postTheme}
        sandbox="allow-scripts allow-forms allow-same-origin" /> : <p role="status">Opening preview...</p>
      : <div className="arena-file">
        {fallback && <small>{remote ? 'Static preview. The interactive page could not be read from the server.' : 'Static preview. Restart Spacron for interactive HTML.'}</small>}
        <Suspense fallback={<p>Opening file...</p>}>
          <FileViewer key={file.path} path={file.path} label={file.name} readOnly onClose={close} onOpenUrl={onOpenUrl}
            onOpenFile={path => setFile({ path, name: path.split(/[\\/]/).pop() || path, is_dir: false })} />
        </Suspense>
      </div>}
  </>;
}

type Rates = [number, number, number];

type LoggedUsage = {
  model: string | null;
  tokens: number;
  estimatedUsd: number | null;
  reportedUsd: number | null;
};

function useLoggedUsage(provider?: string, sessionId?: string | null, running = false) {
  const [usage, setUsage] = useState<LoggedUsage | null>(null);
  useEffect(() => {
    setUsage(null);
    if (!provider || !sessionId) return;
    const source = provider.replace(/^acp:/, '');
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async (retry: boolean) => {
      const result = await invoke<LoggedUsage | null>('stats_arena_usage', {
        provider: source, sessionId,
      }).catch(() => null);
      if (closed) return;
      if (result) setUsage(result);
      // Antigravity writes usage to the conversation DB during the turn.
      // Other providers use live events until their final log is available.
      if (running && source === 'antigravity') timer = setTimeout(() => void read(false), result ? 20000 : 3000);
      else if (!running && !result && retry) timer = setTimeout(() => void read(false), 2500);
    };
    if (!running || source === 'antigravity') void read(true);
    return () => { closed = true; clearTimeout(timer); };
  }, [provider, sessionId, running]);
  return usage;
}

function Metrics({ id, logged }: { id: string; logged: LoggedUsage | null }) {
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
  const model = metrics?.usage && !logged ? metrics.reportedModel || record.model : null;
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
  // A matched log can contain several models. Never price that mix at one live rate.
  const estimate = logged ? logged.estimatedUsd : (rates && usage ? (Math.max(0, usage.input - usage.cached) * rates[0]
    + usage.output * rates[1] + usage.cached * rates[2]) / 1e6 : null);
  const money = (amount: number, currency = 'USD') =>
    (currency === 'USD' ? '$' : currency + ' ') + amount.toFixed(amount > 0 && amount < 0.01 ? 4 : 2);
  const cost = metrics?.cost ?? (logged?.reportedUsd != null ? { amount: logged.reportedUsd, currency: 'USD' } : null);
  const tokens = logged?.tokens ?? metrics?.tokens ?? (usage ? usage.input + usage.output : null);
  return <span className="arena-metrics" title="Used is the provider-reported cost. Expected is the estimated USD price of reported tokens at model rates.">
    Time {duration} · Used {cost ? money(cost.amount, cost.currency) : 'unreported'}
    {' · Expected '}{estimate != null ? '~' + money(estimate)
      : logged ? 'rate unavailable' : running ? 'waiting for usage' : 'unavailable'}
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
    {src ? <iframe ref={frameRef} aria-label={title} className="arena-site" sandbox="allow-scripts allow-forms" src={src} onLoad={postTheme} />
      : <p role="status">{failed ? 'Could not load link.' : 'Opening link...'}</p>}
  </>;
}

function placeLabel(place: number) {
  const suffix = [11, 12, 13].includes(place % 100) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[place % 10] ?? 'th';
  return place + suffix + ' place';
}

function CompetitorChat({ run, competitor, preview, expanded, hidden, canExpand, toggle, expand, index }: {
  run: ArenaRun; competitor: ArenaCompetitor; preview: boolean; expanded: boolean; hidden: boolean;
  canExpand: boolean; toggle: () => void; expand: () => void; index: number;
}) {
  const [rankError, setRankError] = useState(false);
  const rank = run.ranks?.[index] ?? 0;
  const [href, setHref] = useState<string>();
  const [linked, setLinked] = useState<string>();
  const [revision, refresh] = useState(0);
  const sessions = useStore(structuredSessions);
  const errors = useStore(arenaChatErrors);
  const { chatId, command, name, model } = competitor;
  const record = chatId ? sessions[chatId] : null;
  const [revealed, setRevealed] = useState(false);
  const sending = useStore(arenaSending);
  const label = revealed ? name : 'Competitor ' + (index + 1);
  const boundPane = record ? findPaneForRecord(record.id) : null;
  const pane = record ? virtualPaneForStandaloneRecord(record.id) : null;
  const live = !!record && findPaneForRecord(record.id) !== null
    && (record.lifecycle === 'ready' || record.lifecycle === 'working');
  const error = competitor.error || (chatId && errors[chatId]);

  const busy = !error && !!chatId && (sending.has(chatId) || (boundPane !== null &&
    (record?.lifecycle === 'working' || record?.lifecycle === 'starting')));

  const logged = useLoggedUsage(record?.provider, record?.nativeSessionId, busy);

  useEffect(() => {
    // Reopening a run restores its transcript without sending another prompt.
    if (chatId) void hydrateStandaloneVirtualPane(chatId);
  }, [chatId]);

  return <section className="arena-chat" hidden={hidden} aria-label={label}>
    <header>
      {!revealed && <button className="arena-reveal" disabled={busy}
        aria-label={'Reveal competitor ' + (index + 1)}
        title={busy ? 'Available when this competitor finishes' : 'Show agent, model and reasoning'}
        onClick={() => setRevealed(true)}>Reveal</button>}
      {revealed && <AgentBrandMark command={command} name={name} className="bots-agent-mark" />}
      <strong>{label}</strong>
      {revealed && <>
        <span>{logged?.model || record?.arenaMetrics?.reportedModel || record?.model || model || 'Model unavailable'}</span>
        <small>Reasoning: {record?.effort || competitor.effort || 'Default'}</small>
      </>}
      <small>{error ? 'failed' : busy ? 'working' : record?.lifecycle}</small>
      <button className="arena-preview-toggle" onClick={() => { setHref(undefined); toggle(); }}>{preview ? 'Chat' : 'Preview'}</button>
    </header>
    <div className="arena-controls">
      {chatId && <Metrics id={chatId} logged={logged} />}
      <div className="arena-position" role="group" aria-label={'Position for competitor ' + (index + 1)}>
        {run.competitors.map((_, i) => {
          const place = i + 1;
          const selected = rank === place;
          return <button type="button" key={place} aria-pressed={selected}
            aria-label={'Competitor ' + (index + 1) + ', ' + placeLabel(place)}
            title={selected ? 'Clear ' + placeLabel(place) : placeLabel(place)}
            onClick={() => {
              setRankError(false);
              void rankCompetitor(run, index, selected ? 0 : place).catch(() => setRankError(true));
            }}>
            {place}
            {selected && <svg aria-hidden="true" viewBox="0 0 12 12" width="10" height="10">
              <path d="M2 6l3 3 5-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>}
          </button>;
        })}
      </div>
      {rankError && <small role="alert">Could not save ranking. Try again.</small>}
      {revealed && <ArenaDelete run={run} competitor={competitor} />}
      {preview && <button onClick={() => refresh(n => n + 1)}>Refresh</button>}
      {canExpand && <button onClick={expand}>{expanded ? 'Restore' : 'Expand'}</button>}
    </div>
    {preview && href && <LinkPreview key={revision} href={href} title={label + ' link preview'} />}
    {preview && !href && <OutputPreview onOpenUrl={setHref} linked={linked} chatId={chatId} close={toggle} key={revision} folder={competitor.worktreePath || record?.cwd || ''}
      title={revealed ? name + ' preview ' + (index + 1) : label + ' preview'} />}
    {!preview && error && <p role="alert">{revealed ? error : 'This competitor failed. Reveal for details.'}</p>}
    {!preview && !chatId && !error && <p>{(revealed && competitor.worktreePath) || 'No saved chat for this run.'}</p>}
    {record && pane !== null ? <div hidden={preview} className="standalone-structured-panel">
      <TerminalChatView arenaLabel={label} sessionId={pane} savedThreadId={record.id} agentPreset={command} cwd={record.cwd}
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
    {(preview || !record || pane === null) && <PanelSnow />}
  </section>;
}

export function arenaGridColumns(count: number): number {
  if (count <= 1) return 1;
  if (count === 2 || count === 4) return 2;
  return 3;
}

export default function ArenaChats({ run }: { run: ArenaRun }) {
  const [previews, setPreviews] = useState(() => new Set<ArenaCompetitor>());
  const [focused, setExpanded] = useState<ArenaCompetitor | null>(null);
  const [layout, setLayout] = useState<'grid' | 'row'>('grid');
  const expanded = focused && run.competitors.includes(focused) ? focused : null;
  const all = run.competitors.every(c => previews.has(c));
  const multi = run.competitors.length > 1;
  const cols = arenaGridColumns(run.competitors.length);
  const activeLayout = expanded != null || !multi ? 'single' : layout;

  useEffect(() => {
    if (expanded == null) return;
    const restore = (event: KeyboardEvent) => { if (event.key === 'Escape') setExpanded(null); };
    window.addEventListener('keydown', restore);
    return () => window.removeEventListener('keydown', restore);
  }, [expanded]);

  return <>
    <div className="arena-compare">
      {multi && <ArenaJudge key={run.id + run.competitors.length} run={run} />}
      {multi && expanded == null && (
        <div className="arena-layout-toggle" role="group" aria-label="Arena layout">
          <button
            type="button"
            aria-pressed={layout === 'grid'}
            className={layout === 'grid' ? 'is-active' : undefined}
            onClick={() => setLayout('grid')}
          >
            Grid
          </button>
          <button
            type="button"
            aria-pressed={layout === 'row'}
            className={layout === 'row' ? 'is-active' : undefined}
            onClick={() => setLayout('row')}
          >
            Row
          </button>
        </div>
      )}
      <button onClick={() => {
        setExpanded(null);
        setPreviews(new Set(!all || expanded ? run.competitors : []));
      }}>{expanded != null ? 'Compare all' : all ? 'Show all chats' : 'Preview all'}</button>
    </div>
    <div
      className="arena-chats"
      data-compare={all && expanded == null}
      data-layout={activeLayout}
      data-cols={cols}
      style={{ '--arena-cols': cols } as CSSProperties}
    >
      {run.competitors.map((competitor, i) =>
        <CompetitorChat run={run} key={competitor.chatId ?? competitor.worktreePath ?? i} competitor={competitor} index={i}
          preview={previews.has(competitor)} expanded={expanded === competitor} hidden={expanded != null && expanded !== competitor}
          canExpand={multi}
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
