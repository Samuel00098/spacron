'use client';

import { useState, type ReactNode } from 'react';

type Row = [kind: '+' | '-' | ' ', text: string];

export type Chat = {
  agent: string;
  icon: ReactNode;
  title: string;
  branch: string;
  ask: string;
  reply: string;
  files: [name: string, added: number, removed: number][];
  panel: { kind: 'diff'; tab: string; rows: Row[] } | { kind: 'terminal'; tab: string; lines: string[] } | { kind: 'browser'; tab: string };
};

/** A working miniature of the app window (sidebar, chat, side panel) with a made-up project. */
export default function WorkspaceDemo({ project, chats }: { project: string; chats: Chat[] }) {
  const [active, setActive] = useState(0);
  const chat = chats[active];
  const { panel } = chat;

  return (
    <figure className="demo">
      <div className="demo-window">
        <div className="demo-side">
          <p className="demo-label">Projects</p>
          <p className="demo-project">{project}</p>
          <ul className="demo-chats">
            {chats.map((c, i) => (
              <li key={c.title}>
                <button type="button" aria-pressed={i === active} onClick={() => setActive(i)}>
                  {c.icon}
                  <span><b>{c.title}</b><small>{c.agent}</small></span>
                </button>
              </li>
            ))}
          </ul>
          <div className="demo-bots">
            <p className="demo-label">Bots</p>
            <p>Pull request digest</p>
            <p>Error monitor</p>
          </div>
        </div>

        <div className="demo-chat" key={`chat-${active}`}>
          <p className="demo-title"><b>{chat.title}</b> / {project}</p>
          <p className="demo-ask">{chat.ask}</p>
          <p className="demo-reply">{chat.reply}</p>
          <div className="demo-files">
            <p><b>Changed {chat.files.length} files</b></p>
            {chat.files.map(([name, added, removed]) => (
              <p key={name}><span>{name}</span><span><i className="add">+{added}</i> <i className="del">-{removed}</i></span></p>
            ))}
          </div>
          <div className="demo-composer" aria-hidden="true">
            <p>Message {chat.agent}</p>
            <p>{chat.icon}<b>{chat.agent}</b><span className="demo-send">↑</span></p>
          </div>
          <p className="demo-branch">{project} · {chat.branch}</p>
        </div>

        <div className="demo-panel" key={`panel-${active}`}>
          <p className="demo-tab">{panel.tab}</p>
          {panel.kind === 'diff' && (
            <pre className="demo-code">
              {panel.rows.map(([kind, text], i) => (
                <span key={i} className={kind === '+' ? 'add' : kind === '-' ? 'del' : undefined}>{`${kind} ${text}\n`}</span>
              ))}
            </pre>
          )}
          {panel.kind === 'terminal' && (
            <pre className="demo-code">{panel.lines.map((l, i) => <span key={i} className={l.startsWith('✓') ? 'ok' : undefined}>{`${l}\n`}</span>)}</pre>
          )}
          {panel.kind === 'browser' && (
            <div className="demo-site">
              <p>Harbor Coffee</p>
              <strong>Slow mornings, strong coffee.</strong>
              <ul>
                <li><span>Flat white</span><span>$4.50</span></li>
                <li><span>Cold brew</span><span>$5.00</span></li>
                <li><span>Cardamom bun</span><span>$3.75</span></li>
              </ul>
              <em>Order ahead</em>
            </div>
          )}
        </div>
      </div>
      <figcaption>A small working preview with a sample project. Click a chat to switch agents.</figcaption>
    </figure>
  );
}
