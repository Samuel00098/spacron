import './ArenaDelete.css';
import { useState } from 'react';
import { deleteArenaChats, type ArenaRun, type ArenaCompetitor } from '$lib/stores/agentArena';

export default function ArenaDelete({ run, competitor }: { run: ArenaRun; competitor?: ArenaCompetitor }) {
  const [state, setState] = useState<'idle' | 'confirm' | 'busy' | 'error'>('idle');
  const label = competitor ? 'Delete chat' : 'Delete run';
  if (state === 'idle') return <button type="button" title={label} aria-label={label + ' ' + (competitor?.name ?? run.task)}
    onClick={() => setState('confirm')}>{competitor ? 'Delete chat' : 'Delete'}</button>;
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
