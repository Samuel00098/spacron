import { invoke } from '@tauri-apps/api/core';
import { backendInvoke } from '$lib/services/backend';
import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { arenaChatErrors, type ArenaCompetitor, type ArenaRun } from '$lib/stores/agentArena';
import { findPaneForRecord, structuredSessions } from '$lib/services/structured-chat/session-store';
import {
  ensureStandaloneRecordStarted, hydrateStandaloneVirtualPane,
  sendStandaloneStructuredMessage, virtualPaneForStandaloneRecord,
} from '$lib/services/structured-chat/standalone-structured';
import TerminalChatView from '../terminal/TerminalChatView';
import { AgentBrandMark } from '../shared/useAgentBrand';
import '../workspace/StandaloneChats.css';

type Entry = { name: string; is_dir: boolean; path: string };

async function findSite(folder: string, depth = 0): Promise<string | undefined> {
  const entries = await backendInvoke<Entry[]>('fs_read_dir', { path: folder });
  for (const name of ['dist', 'build', 'out']) {
    const dir = entries.find(e => e.is_dir && e.name === name);
    if (!dir) continue;
    const files = await backendInvoke<Entry[]>('fs_read_dir', { path: dir.path });
    const page = files.find(e => !e.is_dir && e.name === 'index.html');
    if (page) return page.path;
  }
  const pages = entries.filter(e => !e.is_dir && /\.html?$/i.test(e.name));
  const index = pages.find(e => /^index\.html?$/i.test(e.name));
  if (index || pages.length === 1) return (index ?? pages[0]).path;
  if (!depth) {
    const folders = entries.filter(e => e.is_dir && !e.name.startsWith('.') && e.name !== 'node_modules');
    if (folders.length === 1) return findSite(folders[0].path, 1);
  }
}

function SitePreview({ folder, title }: { folder: string; title: string }) {
  const [url, setUrl] = useState('');
  const [message, setMessage] = useState('Opening preview...');
  useEffect(() => {
    let closed = false;
    let key: string | undefined;
    const stop = (id: string) => void invoke('preview_arena_stop', { key: id }).catch(() => {});
    void (async () => {
      const path = folder && await findSite(folder);
      if (closed) return;
      if (!path) {
        setMessage('No website yet. Ask the agent to build an index.html file, then refresh.');
        return;
      }
      const [src, id] = await invoke<[string, string]>('preview_arena_start', { path });
      if (closed) return stop(id);
      key = id;
      setUrl(src);
    })().catch(error => {
      if (!closed) setMessage(String(error).includes('Unknown RPC')
        ? 'Restart Spacron to enable Arena previews.'
        : 'Could not open this site. Check the output folder and refresh.');
    });
    return () => { closed = true; if (key) stop(key); };
  }, [folder]);
  return url ? <iframe className="arena-site" title={title} src={url}
    sandbox="allow-scripts allow-forms allow-same-origin" /> : <p role="status">{message}</p>;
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
  const model = metrics?.usage && !metrics.cost ? record.model : null;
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
  const amount = metrics?.cost?.amount ?? estimate;
  const currency = metrics?.cost?.currency ?? 'USD';
  const value = amount == null ? '—' : (currency === 'USD' ? '$' : currency + ' ')
    + amount.toFixed(amount > 0 && amount < 0.01 ? 4 : 2);
  return <span className="arena-metrics" title={amount == null ? 'No cost or pricing data available' :
    metrics?.cost ? 'Provider-reported cost' : 'Estimated from token usage and model rates'}>
    Time {duration} · Cost {estimate != null && !metrics?.cost ? '~' : ''}{value}
    {amount == null && metrics?.tokens ? ' · ' + metrics.tokens.toLocaleString() + ' tokens' : ''}
  </span>;
}

function CompetitorChat({ competitor, preview, expanded, hidden, toggle, expand, index }: {
  competitor: ArenaCompetitor; preview: boolean; expanded: boolean; hidden: boolean;
  toggle: () => void; expand: () => void; index: number;
}) {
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
      <span>{model || 'CLI default'}</span>
      <small>{record?.lifecycle}</small>
    </header>
    <div className="arena-controls">
      {chatId && <Metrics id={chatId} />}
      <button onClick={toggle}>{preview ? 'Chat' : 'Preview'}</button>
      {preview && <>
        <button onClick={() => refresh(n => n + 1)}>Refresh</button>
        <button onClick={expand}>{expanded ? 'Restore' : 'Expand'}</button>
      </>}
    </div>
    {preview && <SitePreview key={revision} folder={competitor.worktreePath || record?.cwd || ''}
      title={name + ' preview ' + (index + 1)} />}
    {!preview && error && <p role="alert">{error}</p>}
    {!preview && !chatId && !error && <p>{competitor.worktreePath || 'No saved chat for this run.'}</p>}
    {record && pane !== null ? <div hidden={preview} className="standalone-structured-panel">
      <TerminalChatView sessionId={pane} agentPreset={command} cwd={record.cwd}
        isRunning={live} structuredAgent={record.provider} lazyStart={!live}
        pendingModel={record.model} pendingEffort={record.effort}
        onLazySend={(text, images) => sendStandaloneStructuredMessage(record.id, text, images)}
        onEnsureStarted={() => ensureStandaloneRecordStarted(record.id)} />
    </div> : !preview && chatId && !error && <p>This chat is no longer available.</p>}
  </section>;
}

export default function ArenaChats({ run }: { run: ArenaRun }) {
  const [previews, setPreviews] = useState<boolean[]>([]);
  const [expanded, setExpanded] = useState<number | null>(null);
  const all = run.competitors.every((_, i) => previews[i]);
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
        setPreviews(run.competitors.map(() => !all || expanded != null));
      }}>{expanded != null ? 'Compare all' : all ? 'Show all chats' : 'Preview all'}</button>
    </div>
    <div className="arena-chats" data-compare={all && expanded == null}>
      {run.competitors.map((competitor, i) =>
        <CompetitorChat key={competitor.chatId ?? i} competitor={competitor} index={i}
          preview={!!previews[i]} expanded={expanded === i} hidden={expanded != null && expanded !== i}
          expand={() => setExpanded(expanded === i ? null : i)}
          toggle={() => {
            setExpanded(null);
            setPreviews(run.competitors.map((_, j) => i === j ? !previews[j] : !!previews[j]));
          }} />)}
    </div>
  </>;
}
