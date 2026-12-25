import { questionBlock } from '../shared/questionBlock';
export { questionBlock } from '../shared/questionBlock';
import type { ChatAsk } from './QuestionCard';

type Row = { id: string; kind: string; text: string; changes?: unknown[]; visuals?: unknown };

export function panelHistory<T extends Row>(messages: T[], native: ChatAsk | undefined, _busy: boolean) {
  if (!native) return { rows: messages as (T & { pastQuestions?: string[] })[], ask: undefined };
  let last = messages.at(-1);
  for (let i = messages.length - 1; i >= 0 && last?.kind === 'activity'; i--) last = messages[i - 1];
  const rows: (T & { pastQuestions?: string[] })[] = [];
  for (const row of messages) {
    if (row.kind !== 'assistant') { rows.push(row); continue; }
    const current = row === last;
    const block = current ? questionBlock(row.text) : undefined;
    const duplicate = Boolean(
      block && native.questions.length > 0
      && block.questions.every(q => native.questions.some(a => a.text.trim() === q.text)),
    );
    const linked = native.id === row.id || (current && duplicate);
    if (!linked) { rows.push(row); continue; }
    const text = (native.id === row.id && native.intro !== undefined ? native.intro : duplicate ? block?.intro : native.intro) ?? row.text;
    if (text || row.changes?.length || row.visuals) rows.push({ ...row, text });
  }
  return { rows, ask: native };
}
