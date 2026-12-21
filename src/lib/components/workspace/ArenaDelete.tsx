import './ArenaDelete.css';
import { useState } from 'react';
import { deleteArenaChats, type ArenaRun, type ArenaCompetitor } from '$lib/stores/agentArena';

export default function ArenaDelete({ run, competitor }: { run: ArenaRun; competitor?: ArenaCompetitor }) {
  const [state, setState] = useState<'idle' | 'confirm' | 'busy' | 'error'>('idle');
  const label = competitor ? 'Delete chat' : 'Delete run';
  if (state === 'idle') return <button type="button" title={label} aria-label={label + ' ' + (competitor?.name ?? run.matchName ?? run.task)}
    onClick={() => setState('confirm')}>
    {competitor ? 'Delete chat' : (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
      </svg>
    )}
  </button>;
  return <div className="arena-delete" role="group" aria-label={label}>
    <span>{state === 'error' ? 'Could not delete. Try again.' :
      (competitor ? 'Stop and delete this chat?' : 'Stop and delete all chats in this run?') + ' Files will be kept.'}</span>
    <button disabled={state === 'busy'} onClick={() => setState('idle')}>Cancel</button>
    <button disabled={state === 'busy'} onClick={async () => {
      setState('busy');
      try { await deleteArenaChats(run, competitor); } catch { setState('error'); }
    }}>{label}</button>
  </div>;
}
