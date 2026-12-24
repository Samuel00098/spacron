import { PastedKeyList, pasteKeysPrivately } from '$lib/components/terminal/PastedKeys';
import { secureOutgoing } from '$lib/services/pasted-keys';
import { botKeyTarget } from '$lib/services/bots/bots';
import { useEffect, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import ChatMedia from '$lib/components/terminal/ChatMedia';
import ImageViewer from '$lib/components/shared/ImageViewer';
import { replyMedia } from '$lib/services/chat-media';
import { bots, selectedGroupId, visibleBots, reachableHosts, LOCAL_HOST, type Bot } from '$lib/services/bots/bots';
import { botGroups, clearGroup, deleteGroup, refreshGroups, saveGroup, sendGroupMessage, type BotGroup } from '$lib/services/bots/groups';
import { BotAvatar } from './BotsPanel';
import { HolidaySnow, PanelSnow } from '$lib/components/shared/HolidaySnow';

/** Bots on one host that a group there can include. */
function hostBots(list: Bot[], host: string): Bot[] {
  return visibleBots(list).filter((b) => b.boxId === host);
}

/** Keeps the group list fresh; quickly while any group has a bot answering. */
export function useGroupsPolling(): void {
  const groups = useStore(botGroups);
  const busy = groups.some((g) => g.working);
  useEffect(() => {
    let alive = true;
    const load = () => { if (alive) void refreshGroups().catch(() => {}); };
    load();
    const timer = window.setInterval(load, busy ? 1_500 : 10_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [busy]);
}

/** Create a group, or edit its name and members. */
export function GroupEditor({ group, onDone, onCancel }: { group?: BotGroup; onDone: (id: string) => void; onCancel: () => void }) {
  const all = useStore(bots);
  const hosts = reachableHosts();
  const [host, setHost] = useState(group?.host ?? hosts[0] ?? LOCAL_HOST);
  const list = hostBots(all, host);
  const [name, setName] = useState(group?.name ?? '');
  const [picked, setPicked] = useState<string[]>(group?.botIds ?? []);
  const [error, setError] = useState('');
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  async function save() {
    if (!name.trim()) return setError('Give the group a name.');
    if (picked.length < 2) return setError('Pick at least two bots.');
    try { onDone(await saveGroup(host, name.trim(), picked, group?.id)); } catch (e) { setError(String(e)); }
  }
  return (
    <div className="bots-group-editor">
      <h3>{group ? 'Edit group' : 'New group chat'}</h3>
      <input value={name} placeholder="Group name" aria-label="Group name" onChange={(e) => setName(e.target.value)} />
      {!group && hosts.length > 1 && (
        <select value={host} aria-label="Where the group lives" onChange={(e) => { setHost(e.target.value); setPicked([]); }}>
          {hosts.map((h) => <option key={h} value={h}>{h === LOCAL_HOST ? 'This PC' : 'Remote server'}</option>)}
        </select>
      )}
      <p className="bots-helper">Pick the bots that will talk in this group.</p>
      <div className="bots-group-picks">
        {list.map((b) => (
          <label key={b.id} className="bots-group-pick">
            <input type="checkbox" checked={picked.includes(b.id)} onChange={() => toggle(b.id)} />
            <BotAvatar avatar={b.avatar} size={22} /><span>{b.name}</span>
          </label>
        ))}
        {!list.length && <p className="bots-helper">Create some bots here first.</p>}
      </div>
      {error && <p role="alert" className="bots-error">{error}</p>}
      <div className="bots-group-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="button" className="bots-primary" onClick={() => void save()}>{group ? 'Save' : 'Create group'}</button>
      </div>
    </div>
  );
}

/** One group chat: a shared transcript and a message box. */
export function GroupView({ id, homeRoot }: { id: string; homeRoot: string }) {
  const groups = useStore(botGroups);
  const list = useStore(bots);
  const group = groups.find((g) => g.id === id);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [viewer, setViewer] = useState<{ images: string[]; index: number } | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const count = group?.messages.length ?? 0;
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [count, group?.working]);
  if (!group) return <><div className="bots-body"><p className="bots-helper">This group is gone.</p></div><PanelSnow /></>;
  if (editing) return <><div className="bots-body"><GroupEditor group={group} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} /></div><PanelSnow /></>;
  const byId = new Map(list.filter((b) => b.boxId === group.host).map((b) => [b.id, b]));
  const members = group.botIds.map((b) => byId.get(b)).filter((b): b is Bot => Boolean(b));
  const working = group.working ? byId.get(group.working)?.name ?? 'A bot' : '';
  async function send() {
    if (!text.trim()) return;
    setError('');
    try { await sendGroupMessage(group!.id, await secureOutgoing(text.trim(), botKeyTarget(members))); setText(''); } catch (e) { setError(String(e)); }
  }
  async function act(fn: () => Promise<void>) { setError(''); try { await fn(); } catch (e) { setError(String(e)); } }
  return (
    <div className="bots-group-view">
      <HolidaySnow />
      <header className="bots-group-head">
        <button type="button" className="bots-group-back" aria-label="Back to bots" onClick={() => selectedGroupId.set(null)}>‹</button>
        <div className="bots-group-title">
          <strong>{group.name}</strong>
          <span>{members.map((m) => m.name).join(', ')}</span>
        </div>
        <button type="button" onClick={() => setEditing(true)} disabled={Boolean(group.working)}>Members</button>
        <button type="button" onClick={() => void act(() => clearGroup(group.id))} disabled={Boolean(group.working)}>Clear</button>
        <button type="button" onClick={() => { if (window.confirm(`Delete "${group.name}"?`)) void act(() => deleteGroup(group.id)); }} disabled={Boolean(group.working)}>Delete</button>
      </header>
      <div className="bots-group-log" role="log" aria-live="polite">
        {!count && <p className="bots-helper">Say something. Every bot answers in turn; write @BotName to ask just one.</p>}
        {group.messages.map((m, i) => {
          const bot = byId.get(m.from);
          const kind = m.from === 'user' ? 'user' : m.from === 'system' ? 'system' : 'bot';
          // A bot on a server keeps its files there; only links can be shown from it.
          const media = kind === 'bot' ? replyMedia(m.text, true).filter((ref) => group.host === LOCAL_HOST || /^https:/i.test(ref.path)) : [];
          const home = bot && homeRoot ? `${homeRoot.replace(/[\\/]+$/, '')}/${bot.id}` : null;
          return (
            <div key={`${m.ts}-${i}`} className={`bots-group-msg ${kind}`}>
              {kind === 'bot' && <BotAvatar avatar={bot?.avatar} size={28} />}
              <div className="bots-group-bubble">
                {kind !== 'user' && <small>{m.name}</small>}
                <p>{m.text}</p>
                {media.length > 0 && <ChatMedia media={media} root={bot?.projectDir || home} alsoIn={home} onOpenImage={(images, index) => setViewer({ images, index })} />}
              </div>
            </div>
          );
        })}
        {working && <p className="bots-group-typing">{working} is typing…</p>}
        <div ref={endRef} />
      </div>
      {viewer && <ImageViewer images={viewer.images.map((src, i) => ({ src, name: `Image ${i + 1}` }))} startIndex={viewer.index} onClose={() => setViewer(null)} />}
      {error && <p role="alert" className="bots-error">{error}</p>}
      <form className="bots-group-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <PastedKeyList draft={text} setDraft={setText} />
        <textarea
          value={text}
          rows={2}
          placeholder={group.working ? 'The bots are answering…' : 'Message the group'}
          aria-label="Message the group"
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => pasteKeysPrivately(e, setText, botKeyTarget(members))}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
        />
        <button type="submit" className="bots-primary" disabled={!text.trim() || Boolean(group.working)}>Send</button>
      </form>
    </div>
  );
}
