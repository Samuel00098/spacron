export const FOLLOW_UP_INSTRUCTION = '\n\n<spacron-follow-up-instruction>At the end of every completed response, provide exactly one brief, relevant follow-up message the user could send next, written in the user voice. This is composer metadata, separate from your visible answer. Use exactly this format after your answer: <spacron-follow-up>the suggested user message</spacron-follow-up>. Keep it under 200 characters. Even for a short conversational reply, suggest a natural next user message. Never perform the suggested action automatically.</spacron-follow-up-instruction>';

export function followUpSuggestion(text: string): string {
  const match = /<spacron-follow-up>\s*([^]*?)\s*<\/spacron-follow-up>/i.exec(text);
  const suggestion = match?.[1].replace(/\s+/g, ' ').trim() ?? '';
  return suggestion && suggestion.length <= 240 ? suggestion : '';
}

export function stripFollowUp(text: string): string {
  return text.replace(/<spacron-follow-up-instruction>[^]*?(?:<\/spacron-follow-up-instruction>|$)/g, '')
    .replace(/<spacron-follow-up>[^]*?(?:<\/spacron-follow-up>|$)/g, '').trimEnd();
}

/** Some providers split a final answer into several assistant items. */
export function turnFollowUp(items: readonly { kind: string; text?: string | null }[]): string {
  const parts: string[] = [];
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.kind === 'user') break;
    if (item.kind === 'assistant') parts.unshift(item.text ?? '');
  }
  return followUpSuggestion(parts.join('\n'));
}

/** Chat rows as shown: user and assistant text without the follow-up markup. */
export function stripFollowUpItems<T extends { kind: string; text: string }>(items: T[]): T[] {
  return items.map((item) => (item.kind === 'user' || item.kind === 'assistant') && item.text?.includes('<spacron-follow-up')
    ? { ...item, text: stripFollowUp(item.text) } : item);
}
