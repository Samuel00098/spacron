import { arenaHistoryId } from '$lib/services/arena-project';
import ArenaDelete from './ArenaDelete';
import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { arenaOpen, closeBots } from '$lib/services/bots/bots';
import { structuredSessions } from '$lib/services/structured-chat/session-store';
import { arenaDraftId, arenaHistory, preloadArenaHistory, selectedArenaRun } from '$lib/stores/agentArena';

export default function ArenaSidebar({ projects, activeId }: {
  projects: ReadonlyMap<string, { id: string; root_path: string }>;
  activeId: string | null;
}) {
  const open = useStore(arenaOpen);
  const selected = useStore(selectedArenaRun);
  const history = useStore(arenaHistory);
  const sessions = useStore(structuredSessions);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    void arenaHistoryId().then(id => { if (id) void preloadArenaHistory(id); });
  }, []);

  useEffect(() => {
    for (const project of projects.values()) {
      if (project.id === activeId || /[\\/](?:Spacron Arena|\.spacron[\\/]scratch[\\/]arena)$/i.test(project.root_path)) {
        void preloadArenaHistory(project.id);
      }
    }
  }, [projects, activeId]);

  function show() {
    closeBots();
    arenaOpen.set(true);
    setCollapsed(false);
  }

  return <section className="bots-sidebar" aria-label="Agent Arena" style={{ flex: '0 0 auto' }}>
    <div className="bots-sidebar-heading">
      <button
        type="button"
        className="bots-sidebar-toggle bots-sidebar-toggle-full"
        style={{ color: open ? 'var(--text-primary)' : undefined }}
        onClick={show}
        aria-pressed={open}
      >
        <span>Agent Arena</span>
        {history.length > 0 && <span className="sidebar-fold-count">{history.length}</span>}
      </button>
      <div className="bots-sidebar-heading-actions">
        <button
          type="button"
          aria-label="New Arena run"
          title="New Arena run"
          onClick={() => {
            selectedArenaRun.set(null);
            arenaDraftId.update(id => id + 1);
            show();
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
        <button
          type="button"
          className="bots-sidebar-chevron-btn"
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand Arena history' : 'Collapse Arena history'}
          title={collapsed ? 'Expand Arena history' : 'Collapse Arena history'}
          onClick={() => setCollapsed(!collapsed)}
        >
          <svg className={collapsed ? '' : 'expanded'} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
        </button>
      </div>
    </div>
    {!collapsed && history.map(run => {
      const active = open && selected === run.id;
      const busy = run.competitors.some(a => a.chatId && sessions[a.chatId]?.lifecycle === 'working');
      return <div key={run.id} className="arena-history-entry">
        <button type="button" className={`bots-sidebar-row${active ? ' active' : ''}`}
        aria-current={active || undefined} title={run.task + '\n' + new Date(run.createdAt).toLocaleString()}
        onClick={() => { selectedArenaRun.set(run.id); show(); }}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true" style={{ flex: 'none' }}>
          <path d="M7 3h10v6a5 5 0 0 1-10 0zM7 5H3q0 7 5 7m9-7h4q0 7-5 7m-4 2v6m-5 0h10"/>
        </svg>
        {busy && <span aria-label="Running" style={{ color: 'var(--accent)' }}>&#9679;</span>}
        <span>{run.matchName ?? run.task}</span>
      </button>
      <ArenaDelete run={run} />
      </div>;
    })}
  </section>;
}
