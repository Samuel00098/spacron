import type { AskQuestion } from '../../src/lib/services/structured-chat/ask';

type Prompt = { questions: AskQuestion[]; intro: string };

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
  const questions: AskQuestion[] = [];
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
