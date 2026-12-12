import { questionBlock } from '../shared/questionBlock';
export { questionBlock } from '../shared/questionBlock';
import type { ChatAsk } from './QuestionCard';

type Row = { id: string; kind: string; text: string; changes?: unknown[]; visuals?: unknown };

export function panelHistory<T extends Row>(messages: T[], native: ChatAsk | undefined, busy: boolean) {
  let ask = native;
  let last = messages.at(-1);
  for (let i = messages.length - 1; i >= 0 && last?.kind === 'activity'; i--) last = messages[i - 1];
  const rows: (T & { pastQuestions?: string[] })[] = [];
  for (const row of messages) {
    if (row.kind !== 'assistant') { rows.push(row); continue; }
    const block = questionBlock(row.text);
    const current = row === last;
    if (!ask && current && block && !busy) {
      ask = { ...block, id: row.id, key: JSON.stringify([row.id, block.questions]) };
    }
    const questions = ask?.questions;
    const duplicate = block && questions && block.questions.every(q => questions.some(a => a.text.trim() === q.text));
    const linked = ask?.id === row.id || (current && duplicate);
    if (!linked && !block) { rows.push(row); continue; }
    const text = (duplicate ? block?.intro : linked ? ask?.intro : block?.intro) ?? row.text;
    const pastQuestions = linked ? undefined : block?.questions.map(q => [q.text, ...q.options.map(o => o.label)].join('\n'));
    if (text || pastQuestions || row.changes?.length || row.visuals) rows.push({ ...row, text, pastQuestions });
  }
  return { rows, ask };
}
