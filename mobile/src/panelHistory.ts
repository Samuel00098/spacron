import type { ChatAsk } from './QuestionCard';

type Row = { id: string; kind: string; text: string; changes?: unknown[]; visuals?: unknown };
type Prompt = Pick<ChatAsk, 'questions' | 'intro'>;

const bullet = /^(?:[-*+]|\d+[.)]|[a-z][.)])\s+/i;
const clean = (line: string) => line.trim().replace(bullet, '').replace(/\*\*|__/g, '').trim();

// Only consider a question block at the end. Leave quoted examples, code,
// headings and questions answered by the assistant itself in the reply.
export function questionBlock(text: string): Prompt | undefined {
  const lines = text.trimEnd().split(/\r?\n/);
  let index = lines.length;
  const options: string[] = [];
  while (index && options.length < 10) {
    const line = lines[index - 1].trim();
    if (line && (!bullet.test(line) || clean(line).endsWith('?'))) break;
    if (line) options.unshift(clean(line));
    index--;
  }
  if (options.length === 1) return;
  const questions: ChatAsk['questions'] = [];
  let prefix = '';
  while (index) {
    const line = lines[index - 1];
    if (!line.trim()) { index--; continue; }
    const value = clean(line);
    if (!value.endsWith('?') || /^(?:>|#|\x60|["“]| {4})/.test(line) || value.length > 800) break;
    const parts = value.replace(/([.!?])\s+([A-Z])/g, '$1\n$2').split('\n');
    while (parts.length && parts[parts.length - 1].endsWith('?')) {
      const question = parts.pop()!;
      if (!question.match(/\p{L}/u)) return;
      questions.unshift({
        text: question, header: null, multiple: false, allowOther: true,
        options: questions.length ? [] : options.map((label, i) => ({ id: String(i), label, description: null })),
      });
    }
    index--;
    if (parts.length) { prefix = parts.join(' '); break; }
  }
  if (!questions.length) return;
  const intro = [...lines.slice(0, index), prefix].join('\n').trim();
  if ((intro.match(/^\s*(?:\x60{3}|~~~)/gm)?.length ?? 0) % 2) return;
  return { intro, questions };
}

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
