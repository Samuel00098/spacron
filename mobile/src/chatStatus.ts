export type StatusTone = 'ok' | 'warn' | 'bad' | 'idle';

/** Maps a desktop chat summary to the mobile status label; non-running chats always read Idle. */
export function chatPhase(chat: { phase?: string; busy?: boolean }): string {
  const raw = (chat.phase ?? '').toLowerCase();
  if (/(input|wait|block)/.test(raw)) return 'Needs input';
  if (/(fail|error)/.test(raw)) return 'Failed';
  if (typeof chat.busy === 'boolean') return chat.busy ? 'Running' : 'Idle';
  if (/(run|work|start)/.test(raw)) return 'Running';
  return 'Idle';
}

export function statusTone(status?: string): StatusTone {
  const v = (status ?? '').toLowerCase();
  if (/(success|done|complete|finish)/.test(v)) return 'ok';
  if (/(run|work|active|progress)/.test(v)) return 'ok';
  if (/(input|wait|block)/.test(v)) return 'warn';
  if (/(fail|error)/.test(v)) return 'bad';
  return 'idle';
}
